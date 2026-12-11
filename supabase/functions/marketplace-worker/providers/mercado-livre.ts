import { capabilities, failureFromResponse, integerMinor, requireCapability,
  type ListingCommand,type MarketplaceProviderContract,type NormalizedOrder,type NormalizedReturn,
  type NormalizedShipment,type OrderStatus,type ProviderCapability,type ReturnStatus,type ShipmentStatus }
  from '../../_shared/integrations/provider-contract.ts';
type Account = { seller: string; token: string; stockEnabled: boolean; listingEnabled?: boolean;
  capabilities?: ProviderCapability[]; country?: string; contractVersion?: string };
type Target = { product?: string; store?: string; node?: string; variation?: string };
type Location = { type: string; store_id?: string | number; network_node_id?: string; quantity: number };
type Variant = { id: number; available_quantity: number; user_product_id?: string };
type EditPayload = { title:string; description:string; images:string[]; attributes:Record<string,unknown>;
  variations:unknown[]; price_minor?:number; status:'active'|'paused' };

function providerStatus(data:Record<string,unknown>){
  if(!Object.prototype.hasOwnProperty.call(data,'status'))return{raw:null,reviewReason:'status_missing'};
  if(data.status===null)return{raw:null,reviewReason:'status_null'};
  const raw=String(data.status);return raw.trim()?{raw}:{raw,reviewReason:'status_blank'};
}

export function provider(account: Account, http: typeof fetch) {
  const granted = account.capabilities ?? [
    'catalog.read', 'orders.read', 'stock.read', 'price.read', 'shipping.read', 'returns.read', 'payments.read',
    ...(account.stockEnabled ? ['stock.write' as const] : []),
    ...(account.listingEnabled ? ['price.write' as const, 'listing.edit' as const] : []),
  ];
  const capabilityState = capabilities({ provider: 'ML', country: account.country ?? 'BR',
    contractVersion: account.contractVersion ?? 'v1', approved: true, capabilities: granted });
  async function request(path: string, body?: unknown, version?: string, method?: 'POST' | 'PUT' | 'DELETE', idempotencyKey?: string) {
    const headers: Record<string, string> = { Authorization: 'Bearer ' + account.token };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (version) headers['x-version'] = version;
    if (idempotencyKey) headers['X-Idempotency-Key'] = idempotencyKey;
    const response = await http('https://api.mercadolibre.com' + path, {
      method: method ?? (body === undefined ? 'GET' : 'PUT'),
      redirect: 'error',
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      throw failureFromResponse(response.status, undefined, response.headers.get('Retry-After'));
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
  function normalizedListing(value:Record<string,unknown>){const variants=Array.isArray(value.variations)?value.variations as Array<Variant&{seller_custom_field?:string}>:[];
    return{id:String(value.id),title:String(value.title??value.id),status:String(value.status??'unknown'),
      updatedAt:typeof value.last_updated==='string'?value.last_updated:null,priceMinor:integerMinor(value.price??0),
      currency:String(value.currency_id??'BRL'),merchantSku:value.seller_custom_field==null?null:String(value.seller_custom_field),
      providerProductId:value.user_product_id==null?null:String(value.user_product_id),tags:Array.isArray(value.tags)?value.tags.map(String):[],
      variations:variants.map(variant=>({id:String(variant.id),sku:variant.seller_custom_field??null,
        providerProductId:variant.user_product_id??null}))}}
  const api = {
    item,
    async listing(id: string) {
      requireCapability(capabilityState,'catalog.read');
      return normalizedListing(await item(id));
    },
    async stockSnapshot(id: string) {
      requireCapability(capabilityState,'stock.read');
      const listing = await item(id), variants: Variant[] = listing.variations ?? [];
      return variants.length ? variants.map(variant=>({variationId:String(variant.id),available:Number(variant.available_quantity)}))
        .map(value=>({...value,providerVersion:listing.last_updated??null}))
        : [{variationId:'',available:Number(listing.available_quantity),providerVersion:listing.last_updated??null}];
    },
    async priceSnapshot(id: string) {
      requireCapability(capabilityState,'price.read');
      const listing=await item(id), variants: Array<Variant & {price?:number}> = listing.variations ?? [];
      return variants.length ? variants.map(variant=>({variationId:String(variant.id),
        amountMinor:integerMinor(variant.price ?? listing.price),currency:String(listing.currency_id)}))
        : [{variationId:'',amountMinor:integerMinor(listing.price),currency:String(listing.currency_id)}];
    },
    async warehouseLocations(id:string,variationId?:string){
      requireCapability(capabilityState,'stock.read');
      const listing=await item(id),variants:Variant[]=listing.variations??[];
      const selected=variationId?variants.find(variant=>String(variant.id)===variationId):undefined;
      if(variationId&&!selected)throw Error('invalid_location');
      const product=variationId?selected?.user_product_id:listing.user_product_id;
      if(product==null){
        if(listing.tags?.some((tag:string)=>['warehouse_management','multiwarehouse','user_product_listing'].includes(tag)))
          throw Error('invalid_location');
        throw Error('unsupported_stock');
      }
      if(typeof product!=='string'||!/^MLBU\d+$/.test(product))throw Error('invalid_location');
      const{data}=await request('/user-products/'+product+'/stock');
      if(!Array.isArray(data.locations))throw Error('invalid_location');
      const locations=data.locations.map((value:Record<string,unknown>)=>{
        const type=typeof value.type==='string'?value.type:'',store=String(value.store_id??''),
          node=typeof value.network_node_id==='string'?value.network_node_id:'',quantity=Number(value.quantity);
        if(!type||!Number.isSafeInteger(quantity)||quantity<0)throw Error('invalid_location');
        if(type==='selling_address'&&!store&&!node)return{type,store:'selling_address',node:'default',quantity};
        if(!store||!node)throw Error('invalid_location');
        return{type,store,node,quantity};
      });
      return{product,locations};
    },
    async identity() {
      const { data } = await request('/users/me');
      if (String(data.id) !== account.seller) throw Error('ownership');
      return account.seller;
    },
    async catalog(cursor='') {
      requireCapability(capabilityState, 'catalog.read');
      const query = new URLSearchParams({ search_type: 'scan' });if(cursor)query.set('scroll_id',cursor);
      const {data}=await request('/users/'+encodeURIComponent(account.seller)+'/items/search?'+query);
      if(!Array.isArray(data.results))throw Error('invalid_catalog');const items=[];
      for(const id of data.results)items.push(normalizedListing(await item(id)));
      return{items,cursor:data.scroll_id??null};
    },
    async order(id: string) {
      requireCapability(capabilityState, 'orders.read');
      if (!/^[1-9]\d*$/.test(id)) throw Error('invalid_order');
      const { data } = await request('/orders/' + id);
      if (String(data.id) !== id || String(data.seller?.id) !== account.seller) throw Error('ownership');
      const paymentStatuses:Record<string,NormalizedOrder['payments'][number]['status']>={approved:'captured',pending:'pending',
        in_process:'authorized',authorized:'authorized',cancelled:'cancelled',rejected:'failed',refunded:'refunded'};
      const payments:NormalizedOrder['payments']=(Array.isArray(data.payments)?data.payments:[]).map((payment:Record<string,unknown>)=>({
        id: String(payment.id),
        status:paymentStatuses[String(payment.status??'pending')]??'failed',
        amountMinor: integerMinor(payment.transaction_amount), currency: String(data.currency_id ?? 'BRL'),
        occurredAt: typeof payment.date_approved === 'string' ? payment.date_approved : data.last_updated ?? null,
      }));
      const refunds = (Array.isArray(data.payments) ? data.payments : []).flatMap((payment: Record<string, unknown>) => {
        const amountMinor = integerMinor(payment.transaction_amount_refunded ?? 0);
        return amountMinor > 0 ? [{ id: String(payment.id) + ':refund', paymentId: String(payment.id), amountMinor,
          currency: String(data.currency_id ?? 'BRL'), occurredAt: data.last_updated ?? null }] : [];
      });
      const statuses:Record<string,OrderStatus>={payment_required:'pending',payment_in_process:'processing',confirmed:'processing',
        paid:'paid',cancelled:'cancelled'};const providerStatus=String(data.status??'');const status=statuses[providerStatus]??'review_required';
      return {
        id,
        status,
        updatedAt:data.last_updated??null,currency:String(data.currency_id??'BRL'),
        updated: data.last_updated,
        pack: data.pack_id,
        payments,refunds,providerStatus,reviewRequired:status==='review_required',
        shipment:null,
        shipmentId: data.shipping?.id == null ? null : String(data.shipping.id),
        lines: data.order_items.map((
          line: { item: { id: string; variation_id: number | null }; quantity: number },
        ) => ({
          listing: line.item.id,listingId:line.item.id,
          variation: String(line.item.variation_id ?? ''),variationId:String(line.item.variation_id??''),
          quantity: line.quantity,
        })),
      } satisfies NormalizedOrder & {updated:string;pack:unknown;shipmentId:string|null;
        lines:Array<{listing:string;variation:string;listingId:string;variationId:string;quantity:number}>};
    },
    async shipment(id: string) {
      requireCapability(capabilityState, 'shipping.read');
      if (!/^[1-9]\d*$/.test(id)) throw Error('invalid_shipment');
      const { data } = await request('/shipments/' + id);
      const sender = data.sender_id ?? data.sender?.id;
      if (String(data.id) !== id || (sender != null && String(sender) !== account.seller)) throw Error('ownership');
      const source=providerStatus(data),mapped:Record<string,ShipmentStatus>={pending:'pending',ready_to_ship:'ready',
        handling:'ready',shipped:'shipped',delivered:'delivered',delayed:'delayed',not_delivered:'failed',cancelled:'failed',returned:'returned'};
      const status=source.raw===null?null:mapped[source.raw]??null,reviewReason=source.reviewReason??(status===null?'status_unknown':undefined);
      return { id, orderId: data.order_id == null ? null : String(data.order_id), status,
        substatus: data.substatus == null ? null : String(data.substatus),
        tracking: data.tracking_number == null ? null : String(data.tracking_number),
        carrier: data.tracking_method == null ? null : String(data.tracking_method),
        updatedAt: typeof data.date_last_updated === 'string' ? data.date_last_updated : null,providerStatus:source.raw,
        reviewRequired:reviewReason!==undefined,...(reviewReason===undefined?{}:{reviewReason}) } satisfies NormalizedShipment;
    },
    async returnRecord(id: string) {
      requireCapability(capabilityState, 'returns.read');
      if (!/^[1-9]\d*$/.test(id)) throw Error('invalid_return');
      const { data } = await request('/post-purchase/v2/claims/' + id);
      if (String(data.id) !== id || (data.seller_id != null && String(data.seller_id) !== account.seller)) throw Error('ownership');
      const source=providerStatus(data),statuses:Record<string,ReturnStatus>={opened:'requested',closed:'inspected',
        cancelled:'rejected',rejected:'rejected'};
      const status=source.raw===null?null:statuses[source.raw]??null,reviewReason=source.reviewReason??(status===null?'status_unknown':undefined);
      return { id, orderId: String(data.resource_id), status,
        reason: data.reason_id == null ? null : String(data.reason_id),
        createdAt: typeof data.date_created === 'string' ? data.date_created : null,
        updatedAt: typeof data.last_updated === 'string' ? data.last_updated : null,
        lines: Array.isArray(data.items) ? data.items.map((line: Record<string, unknown>) => ({
          listingId: String(line.item_id), variationId: line.variation_id == null ? '' : String(line.variation_id),
          quantity: Number(line.quantity),
        })) : [],providerStatus:source.raw,reviewRequired:reviewReason!==undefined,
        ...(reviewReason===undefined?{}:{reviewReason}) } satisfies NormalizedReturn;
    },
    async stock(id: string, target: Target, readQuantity: () => Promise<number>) {
      requireCapability(capabilityState, 'stock.write');
      if (account.stockEnabled !== true) throw Error('writes_disabled');
      const listing = await item(id);
      if (listing.shipping?.logistic_type === 'fulfillment') throw Error('unsupported_stock');
      const variants: Variant[] = listing.variations ?? [];
      const providerProduct = target.variation
        ? variants.find((v) => String(v.id) === target.variation)?.user_product_id
        : listing.user_product_id;
      const product = target.product ?? providerProduct;
      if (product) {
        if (
          product !== providerProduct || !/^MLBU\d+$/.test(product) || Boolean(target.store) !== Boolean(target.node)
        ) throw Error('invalid_location');
        const path = '/user-products/' + product + '/stock';
        const sellingAddress=target.store==='selling_address'&&target.node==='default';
        const location = (data: { locations: Location[] }) => {
          if(sellingAddress)return data.locations.find(value=>value.type==='selling_address');
          const seller = data.locations.filter((value) => value.type === 'seller_warehouse');
          return target.store && target.node
            ? seller.find((value) => String(value.store_id) === target.store && value.network_node_id === target.node)
            : seller.length === 1 ? seller[0] : undefined;
        };
        if(sellingAddress){
          const q=await quantity(readQuantity),body=variants.length?{variations:variants.map(variant=>
            String(variant.id)===target.variation?{id:variant.id,available_quantity:q}:{id:variant.id})}:{available_quantity:q};
          const result=await request('/items/'+id,body);
          if(result.data.warnings?.length||result.data.cause?.some((cause:{type:string})=>cause.type==='warning'))
            throw Error('stock_unverified');
          for(let attempt=0;attempt<5;attempt++){
            const current=location((await request(path)).data);
            if(current?.quantity===q)return;
            if(attempt<4)await new Promise(resolve=>setTimeout(resolve,250*(2**attempt)));
          }
          const current=await item(id);
          verify({},target.variation
            ?current.variations?.find((variant:Variant)=>String(variant.id)===target.variation)?.available_quantity
            :current.available_quantity,q);
          return;
        }
        for (let attempt = 0; attempt < 2; attempt++) {
          const snapshot = await request(path), loc = location(snapshot.data);
          if (!snapshot.version || !loc) throw Error('invalid_location');
          const q = await quantity(readQuantity);
          try {
            const result = await request(path + '/type/' + (sellingAddress?'selling_address':'seller_warehouse'), {
              locations: [sellingAddress?{quantity:q}:{store_id:loc.store_id,network_node_id:loc.network_node_id,quantity:q}],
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
      requireCapability(capabilityState, 'price.write');
      if(!Number.isFinite(value)||value<0||value!==Math.round(value*100)/100)throw Error('invalid_price');
      return mutateListing(id,{price:value},current=>Number(current.price)===value);
    },
    async status(id:string,value:'active'|'paused'){
      requireCapability(capabilityState, 'listing.edit');
      if(!['active','paused'].includes(value))throw Error('invalid_status');
      return mutateListing(id,{status:value},current=>current.status===value);
    },
    async edit(id:string,payload:EditPayload){
      requireCapability(capabilityState, 'listing.edit');
      if(!payload.title.trim()||(payload.price_minor!==undefined&&(!Number.isSafeInteger(payload.price_minor)||payload.price_minor<0))
        ||!['active','paused'].includes(payload.status)||!Array.isArray(payload.images)
        ||!payload.attributes||Array.isArray(payload.attributes)||!Array.isArray(payload.variations))throw Error('invalid_edit');
      if(account.listingEnabled!==true)throw Error('writes_disabled');
      await item(id);
      const price=payload.price_minor===undefined?undefined:payload.price_minor/100;
      const attributes=Object.entries(payload.attributes).map(([id,value])=>({id,
        ...(typeof value==='object'&&value!==null?value as Record<string,unknown>:{value_name:String(value)})}));
      const changed=await request('/items/'+id,{title:payload.title,pictures:payload.images.map(source=>({source})),
        attributes,variations:payload.variations,...(price===undefined?{}:{price}),status:payload.status});
      const description=await request('/items/'+id+'/description',{plain_text:payload.description});
      const current=await item(id);const currentDescription=(await request('/items/'+id+'/description')).data;
      if(changed.data.warnings?.length||description.data.warnings?.length||current.title!==payload.title
        ||(price!==undefined&&Number(current.price)!==price)||current.status!==payload.status||currentDescription.plain_text!==payload.description)
        throw Error('listing_unverified');
      return current;
    },
    async create(payload: Record<string, unknown>, idempotencyKey: string) {
      requireCapability(capabilityState, 'listing.create');
      if (!idempotencyKey || typeof payload.title !== 'string' || !payload.title.trim()) throw Error('invalid_listing');
      const { data } = await request('/items', payload, undefined, 'POST', idempotencyKey);
      if (!/^MLB\d+$/.test(String(data.id)) || String(data.seller_id) !== account.seller) throw Error('ownership');
      return data;
    },
    async refund(_paymentId: string, _amountMinor: number, _idempotencyKey: string) {
      requireCapability(capabilityState, 'payments.refund');
      throw Error('capability_unavailable');
    },
    capabilities: () => capabilityState,
  };
  return Object.assign(api,{
    async orders(query:{id?:string;timeFrom?:number;timeTo?:number;cursor?:string}){
      if(query.id)return{items:[await api.order(query.id)],cursor:null};
      const {timeFrom,timeTo}=query;
      if(!Number.isSafeInteger(timeFrom)||!Number.isSafeInteger(timeTo)||timeFrom!>=timeTo!||timeTo!-timeFrom!>31*86400000)
        throw Error('invalid_order');
      const offset=query.cursor??'0';if(!/^\d+$/.test(offset))throw Error('invalid_order');
      const params=new URLSearchParams({seller:account.seller,'order.date_created.from':new Date(timeFrom!).toISOString(),
        'order.date_created.to':new Date(timeTo!).toISOString(),sort:'date_desc',offset,limit:'50'});
      const {data}=await request('/orders/search?'+params);
      if(!Array.isArray(data.results)||!data.paging||!Number.isSafeInteger(data.paging.total)||
        !Number.isSafeInteger(data.paging.offset)||!Number.isSafeInteger(data.paging.limit))throw Error('invalid_order');
      const items=[];for(const result of data.results){const id=String(result?.id??'');if(!/^[1-9]\d*$/.test(id))throw Error('invalid_order');
        items.push(await api.order(id))}
      const next=data.paging.offset+data.paging.limit;
      return{items,cursor:next<data.paging.total&&items.length?String(next):null};
    },
    async returns(query:{id?:string}){if(!query.id)throw Error('invalid_return');return{items:[await api.returnRecord(query.id)],cursor:null}},
    async execute(command:ListingCommand){if(command.kind==='create'){await api.create(command.payload,command.idempotencyKey);return}
      if(command.kind==='price'){await api.price(command.listingId,command.priceMinor/100);return}
      if(command.kind==='status'){await api.status(command.listingId,command.status);return}
      await api.edit(command.listingId,{title:command.title,description:command.description,images:[],attributes:command.attributes,
        variations:[],status:'active'})},
  }) satisfies MarketplaceProviderContract & typeof api;
}
