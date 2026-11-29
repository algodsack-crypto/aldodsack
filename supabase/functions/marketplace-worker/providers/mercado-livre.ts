import { providerError } from '../../_shared/integrations/helpers.ts';
type Account = { seller: string; token: string; stockEnabled: boolean; listingEnabled?: boolean };
type Target = { product?: string; store?: string; node?: string; variation?: string };
type Location = { type: string; store_id: string | number; network_node_id: string; quantity: number };
type Variant = { id: number; available_quantity: number; user_product_id?: string };

export function provider(account: Account, http: typeof fetch) {
  async function request(path: string, body?: unknown, version?: string) {
    const headers: Record<string, string> = { Authorization: 'Bearer ' + account.token };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (version) headers['x-version'] = version;
    const response = await http('https://api.mercadolibre.com' + path, {
      method: body === undefined ? 'GET' : 'PUT',
      redirect: 'error',
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const delay = response.headers.get('Retry-After');
      throw Object.assign(Error(providerError(response.status).code), {
        status: response.status,
        retryAfter: delay && /^\d+$/.test(delay) ? Number(delay) : null,
      });
    }
    return {
      data: response.status === 204 && body !== undefined ? {} : await response.json(),
      version: response.headers.get('x-version'),
    };
  }
  async function item(id: string) {
    if (!/^MLB\d+$/.test(id)) throw Error('invalid_item');
    const { data } = await request('/items/' + id);
    if (data.id !== id || String(data.seller_id) !== account.seller) throw Error('ownership');
    return data;
  }
  async function quantity(read: () => Promise<number>) {
    const q = await read();
    if (!Number.isSafeInteger(q) || q < 0) throw Error('invalid_quantity');
    return q;
  }
  function verify(
    reply: { warnings?: unknown[]; cause?: { type: string }[] },
    actual: number,
    expected: number,
  ) {
    if (reply.warnings?.length || reply.cause?.some((c) => c.type === 'warning') || actual !== expected) {
      throw Error('stock_unverified');
    }
  }
  async function mutateListing(id:string,body:Record<string,unknown>,matches:(item:Record<string,unknown>)=>boolean){
    if(account.listingEnabled!==true)throw Error('writes_disabled');
    const initial=await item(id);
    if(matches(initial))return initial;
    const result=await request('/items/'+id,body);
    const current=await item(id);
    if(result.data.warnings?.length||result.data.cause?.some((cause:{type:string})=>cause.type==='warning')||!matches(current))
      throw Error('listing_unverified');
    return current;
  }
  return {
    item,
    async identity() {
      const { data } = await request('/users/me');
      if (String(data.id) !== account.seller) throw Error('ownership');
      return account.seller;
    },
    async *catalog() {
      let cursor = '';
      do {
        const query = new URLSearchParams({ search_type: 'scan' });
        if (cursor) query.set('scroll_id', cursor);
        const { data } = await request(
          '/users/' + encodeURIComponent(account.seller) + '/items/search?' + query,
        );
        if (!Array.isArray(data.results)) throw Error('invalid_catalog');
        if (!data.results.length) return;
        for (const id of data.results) yield await item(id);
        cursor = data.scroll_id;
      } while (cursor);
    },
    async order(id: string) {
      if (!/^[1-9]\d*$/.test(id)) throw Error('invalid_order');
      const { data } = await request('/orders/' + id);
      if (String(data.id) !== id || String(data.seller?.id) !== account.seller) throw Error('ownership');
      return {
        id,
        status: data.status,
        updated: data.last_updated,
        pack: data.pack_id,
        payments: data.payments.map((p: { id: number; status: string }) => ({ id: p.id, status: p.status })),
        lines: data.order_items.map((
          line: { item: { id: string; variation_id: number | null }; quantity: number },
        ) => ({
          listing: line.item.id,
          variation: String(line.item.variation_id ?? ''),
          quantity: line.quantity,
        })),
      };
    },
    async stock(id: string, target: Target, readQuantity: () => Promise<number>) {
      if (account.stockEnabled !== true) throw Error('writes_disabled');
      const listing = await item(id);
      if (listing.shipping?.logistic_type === 'fulfillment') throw Error('unsupported_stock');
      const variants: Variant[] = listing.variations ?? [];
      if (target.product) {
        const product = target.variation
          ? variants.find((v) => String(v.id) === target.variation)?.user_product_id
          : listing.user_product_id;
        if (
          product !== target.product || !/^MLBU\d+$/.test(target.product) || !target.store ||
          !target.node
        ) throw Error('invalid_location');
        const path = '/user-products/' + target.product + '/stock';
        const location = (data: { locations: Location[] }) =>
          data.locations.find((l) =>
            l.type === 'seller_warehouse' &&
            String(l.store_id) === target.store && l.network_node_id === target.node
          );
        for (let attempt = 0; attempt < 2; attempt++) {
          const snapshot = await request(path), loc = location(snapshot.data);
          if (!snapshot.version || !loc) throw Error('invalid_location');
          const q = await quantity(readQuantity);
          try {
            const result = await request(path + '/type/seller_warehouse', {
              locations: [{ store_id: loc.store_id, network_node_id: loc.network_node_id, quantity: q }],
            }, snapshot.version);
            verify(result.data, location((await request(path)).data)?.quantity ?? -1, q);
            return;
          } catch (error) {
            if (attempt || (error as { status: number }).status !== 409) throw error;
          }
        }
      } else {
        if (
          listing.user_product_id ||
          listing.tags?.some((t: string) => ['warehouse_management', 'multiwarehouse'].includes(t))
        ) throw Error('unsupported_stock');
        if (
          variants.length && !variants.some((v) => String(v.id) === target.variation) ||
          target.variation && !variants.length
        ) throw Error('invalid_variation');
        const q = await quantity(readQuantity);
        const body = variants.length
          ? {
            variations: variants.map((v) =>
              String(v.id) === target.variation ? { id: v.id, available_quantity: q } : { id: v.id }
            ),
          }
          : { available_quantity: q };
        const result = await request('/items/' + id, body);
        const current = await item(id);
        verify(
          result.data,
          target.variation
            ? current.variations.find((v: Variant) => String(v.id) === target.variation)?.available_quantity
            : current.available_quantity,
          q,
        );
      }
    },
    async price(id:string,value:number){
      if(!Number.isFinite(value)||value<0||value!==Math.round(value*100)/100)throw Error('invalid_price');
      return mutateListing(id,{price:value},current=>Number(current.price)===value);
    },
    async status(id:string,value:'active'|'paused'){
      if(!['active','paused'].includes(value))throw Error('invalid_status');
      return mutateListing(id,{status:value},current=>current.status===value);
    },
  };
}
