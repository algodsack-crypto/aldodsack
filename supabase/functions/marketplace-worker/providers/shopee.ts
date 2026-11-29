import { assertVerified, hmacHex, type ShopeeContract, type ShopeeGrant } from '../../shopee-oauth/index.ts';
import { capabilities, failureFromResponse, integerMinor, isoFromSeconds, ProviderFailure,
  requireCapability,type ListingCommand,type MarketplaceProviderContract,type NormalizedOrder,type NormalizedReturn,
  type NormalizedShipment,type OrderStatus,type ProviderCapability,type ReturnStatus,type ShipmentStatus }
  from '../../_shared/integrations/provider-contract.ts';

export type ShopeeCredentials = ShopeeGrant & { partnerKey: string };
export type ShopeeAccountConfiguration = {
  approved: boolean;
  capabilities: ProviderCapability[];
  shopId?: number;
};

export async function signRequest(
  contract: ShopeeContract,
  credentials: ShopeeCredentials,
  path: string,
  timestamp: number,
) {
  assertVerified(contract);
  if (!credentials.partnerKey || !credentials.accessToken || !Number.isSafeInteger(credentials.shopId) ||
    credentials.shopId <= 0) throw Error('credentials_unavailable');
  return hmacHex(credentials.partnerKey,
    contract.partnerId + path + timestamp + credentials.accessToken + credentials.shopId);
}
export function provider(
  contract: ShopeeContract,
  credentials: ShopeeCredentials,
  configuration: ShopeeAccountConfiguration,
  http: typeof fetch,
) {
  assertVerified(contract);
  const state = capabilities({ provider: 'Shopee', country: contract.country!, contractVersion: 'v2',
    approved: configuration.approved, capabilities: configuration.capabilities });

  function ready(capability: ProviderCapability) {
    if (!credentials.partnerKey || !credentials.accessToken || !credentials.refreshToken ||
      !Number.isSafeInteger(credentials.shopId) || credentials.shopId <= 0 ||
      !credentials.expiresAt || Number.isNaN(Date.parse(credentials.expiresAt))) throw Error('credentials_unavailable');
    if (Date.parse(credentials.expiresAt) <= Date.now() + 60_000) throw Error('refresh_required');
    if (configuration.shopId !== undefined && configuration.shopId !== credentials.shopId) throw Error('ownership');
    requireCapability(state, capability);
  }

  async function request(
    capability: ProviderCapability,
    path: string,
    query: Record<string, string | number> = {},
    body?: unknown,
    idempotencyKey?: string,
  ) {
    ready(capability);
    const timestamp = Math.floor(Date.now() / 1000);
    const url = new URL(path, contract.host);
    url.search = new URLSearchParams({
      partner_id: contract.partnerId!, timestamp: String(timestamp),
      access_token: credentials.accessToken, shop_id: String(credentials.shopId),
      sign: await signRequest(contract, credentials, path, timestamp),
      ...Object.fromEntries(Object.entries(query).map(([key, value]) => [key, String(value)])),
    }).toString();
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (body !== undefined && !idempotencyKey) throw Error('idempotency_required');
    const response = await http(url, { method: body === undefined ? 'GET' : 'POST', redirect: 'error', headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw failureFromResponse(response.status, data, response.headers.get('Retry-After'));
    if (data.error) {
      const code = String(data.error);
      if (/too_many|rate/i.test(code)) throw new ProviderFailure('rate_limit', true, 429,
        Number(response.headers.get('Retry-After') || 0) || undefined, 'rate_limited');
      if (/token|auth|permission/i.test(code)) throw new ProviderFailure('auth', false, 401, undefined,
        'reauthorization_required');
      throw new ProviderFailure('permanent', false, 422, undefined, 'provider_rejected');
    }
    const result = data.response ?? data;
    if (result.shop_id != null && Number(result.shop_id) !== credentials.shopId) throw Error('ownership');
    return result;
  }

  async function paged(
    capability: ProviderCapability,
    path: string,
    initial: Record<string, string | number>,
    listKey: string,
    cursorKey: 'offset' | 'cursor' | 'page_no',
  ) {
    const cursor = String(initial[cursorKey] ?? (cursorKey === 'page_no' ? 1 : 0));
    const data = await request(capability, path, { ...initial, [cursorKey]: cursor });
    const items=data[listKey];if(!Array.isArray(items))throw Error('invalid_provider_payload');
    if(data.more!==true)return {items,cursor:null};
    const next=data.next_cursor??data.next_offset??(cursorKey==='page_no'?Number(cursor)+1:null);
    if(next==null||String(next)===cursor)throw Error('invalid_pagination');return {items,cursor:String(next)};
  }

  async function models(itemId: number, capability: 'stock.read' | 'price.read') {
    if (!Number.isSafeInteger(itemId) || itemId <= 0) throw Error('invalid_item');
    const data=await request(capability,'/api/v2/product/get_model_list',{item_id:itemId});
    if (!Array.isArray(data.model)) throw Error('invalid_provider_payload');
    return data.model as Record<string,unknown>[];
  }
  function object(value: unknown) {
    if (!value || typeof value!=='object' || Array.isArray(value)) throw Error('invalid_payload');
    return value as Record<string,unknown>;
  }
  function positiveId(value: unknown) { return Number.isSafeInteger(value)&&Number(value)>0; }
  function modelId(value: unknown) { return Number.isSafeInteger(value)&&Number(value)>=0; }

  const api = {
    capabilities: () => state,
    async listing(itemId: number|string) {
      const numericId=Number(itemId);if(!Number.isSafeInteger(numericId)||numericId<=0)throw Error('invalid_item');
      const data=await request('catalog.read','/api/v2/product/get_item_base_info',{item_id_list:numericId});
      const item=Array.isArray(data.item_list)?data.item_list[0]:null;
      if (!item || Number(item.item_id)!==numericId) throw Error('ownership');
      return {id:String(item.item_id),title:String(item.item_name),description:String(item.description??''),
        status:String(item.item_status??'UNKNOWN').toLowerCase(),images:Array.isArray(item.image?.image_url_list)
          ?item.image.image_url_list.map(String):[],attributes:Array.isArray(item.attribute_list)?item.attribute_list:[],
        updatedAt:isoFromSeconds(item.update_time),merchantSku:item.item_sku==null?null:String(item.item_sku)};
    },
    async stockSnapshot(itemId: number|string) {
      return (await models(Number(itemId),'stock.read')).map(model=>({variationId:String(model.model_id),
        available:Number((model.stock_info_v2 as {summary_info?:{total_available_stock?:number}})?.summary_info?.total_available_stock??0),
        providerVersion:model.update_time==null?null:String(model.update_time),
        locations:Array.isArray((model.stock_info_v2 as {seller_stock?:unknown[]})?.seller_stock)
          ?(model.stock_info_v2 as {seller_stock:Array<Record<string,unknown>>}).seller_stock.map(location=>({
            id:String(location.location_id),quantity:Number(location.stock)})):[]}));
    },
    async priceSnapshot(itemId: number|string) {
      return (await models(Number(itemId),'price.read')).map(model=>{const price=Array.isArray(model.price_info)
        ?model.price_info[0] as Record<string,unknown>:{};return {variationId:String(model.model_id),
          currency:String(price.currency ?? (contract.country==='BR'?'BRL':'')),originalMinor:integerMinor(price.original_price??0),
          currentMinor:integerMinor(price.current_price??price.original_price??0),
          amountMinor:integerMinor(price.current_price??price.original_price??0)};});
    },
    async catalog(cursor='0') {
      const page = await paged('catalog.read', '/api/v2/product/get_item_list',
        { offset: cursor, page_size: 100, item_status: 'NORMAL' }, 'item', 'offset');
      return { cursor: page.cursor, items: page.items.map(item => ({
        id: String(item.item_id), status: String(item.item_status ?? 'UNKNOWN').toLowerCase(),
        updatedAt: isoFromSeconds(item.update_time),
      })) };
    },
    async orders(filter: { timeFrom: number; timeTo: number; cursor?: string }) {
      if (!Number.isSafeInteger(filter.timeFrom) || !Number.isSafeInteger(filter.timeTo) ||
        filter.timeFrom <= 0 || filter.timeTo <= filter.timeFrom) throw Error('invalid_period');
      const page = await paged('orders.read', '/api/v2/order/get_order_list', {
        time_range_field: 'update_time', time_from: filter.timeFrom, time_to: filter.timeTo,
        page_size: 100, cursor: filter.cursor ?? '',
      }, 'order_list', 'cursor');
      const summaries = page.items;
      const details: Record<string, unknown>[] = [];
      for (let index = 0; index < summaries.length; index += 50) {
        const orderSnList = summaries.slice(index,index+50).map(order => String(order.order_sn)).join(',');
        const detail = await request('orders.read','/api/v2/order/get_order_detail',{order_sn_list:orderSnList,
          response_optional_fields:'buyer_user_id,buyer_username,estimated_shipping_fee,recipient_address,actual_shipping_fee,item_list,pay_time,shipping_carrier,payment_method,total_amount'});
        if (!Array.isArray(detail.order_list)) throw Error('invalid_provider_payload');
        details.push(...detail.order_list);
      }
      return { cursor: page.cursor, items: details.map(order => {
        const lines = Array.isArray(order.item_list) ? order.item_list as Record<string, unknown>[] : [];
        const total = integerMinor(order.total_amount ?? 0);
        const providerStatus=String(order.order_status??''),status=normalizeOrderStatus(providerStatus);
        return {
          id: String(order.order_sn), status,
          updatedAt: isoFromSeconds(order.update_time), currency: String(order.currency ?? 'BRL'),
          lines: lines.map(line => ({ listingId: String(line.item_id),
            variationId: line.model_id == null ? '' : String(line.model_id),
            quantity: Number(line.model_quantity_purchased),
            unitPriceMinor: integerMinor(line.model_discounted_price ?? 0) })),
          payments:state.enabled.includes('payments.read') ? [{ id: String(order.order_sn) + ':payment',
            status: status === 'cancelled' ? 'cancelled' : order.pay_time ? 'captured':'pending',
            amountMinor: total, currency: String(order.currency ?? 'BRL'), occurredAt: isoFromSeconds(order.pay_time??order.update_time),
            method: order.payment_method == null ? null : String(order.payment_method) }] : [],refunds:[],
          shipment:state.enabled.includes('shipping.read') ? { id: String(order.order_sn) + ':shipment',
            orderId: String(order.order_sn), status: normalizeShipmentStatus(order.order_status),
            substatus: null, tracking: order.tracking_number == null ? null : String(order.tracking_number),
            carrier: order.shipping_carrier == null ? null : String(order.shipping_carrier),
            updatedAt: isoFromSeconds(order.update_time),providerStatus,reviewRequired:status==='review_required' } : null,
          providerStatus,reviewRequired:status==='review_required',
        } satisfies NormalizedOrder;
      }) };
    },
    async returns(filter: { pageNo?: number; pageSize?: number }) {
      const pageNo = filter.pageNo ?? 1, pageSize = filter.pageSize ?? 50;
      if (!Number.isSafeInteger(pageNo) || pageNo <= 0 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100)
        throw Error('invalid_pagination');
      const page = await paged('returns.read', '/api/v2/returns/get_return_list',
        { page_no: pageNo, page_size: pageSize }, 'return', 'page_no');
      return { cursor: page.cursor, items: page.items.map(item => ({
        id: String(item.return_sn), orderId: String(item.order_sn), status: normalizeReturnStatus(item.status),
        reason: item.reason == null ? null : String(item.reason), createdAt: isoFromSeconds(item.create_time),
        updatedAt: isoFromSeconds(item.update_time),
        lines: (Array.isArray(item.item) ? item.item as Record<string, unknown>[] : []).map(line => ({
          listingId: String(line.item_id), variationId: line.model_id == null ? '' : String(line.model_id),
          quantity: Number(line.amount),
        })),providerStatus:String(item.status??''),reviewRequired:!KNOWN_RETURN_STATUSES.has(String(item.status??'').toUpperCase()),
      }) satisfies NormalizedReturn) };
    },
    async stock(payload: unknown, idempotencyKey: string) {
      ready('stock.write');
      const value=object(payload),rows=value.stock_list;
      if(!positiveId(value.item_id)||!Array.isArray(rows)||!rows.length||rows.some(row=>{const item=object(row);
        return !modelId(item.model_id)||!Number.isSafeInteger(item.normal_stock)||Number(item.normal_stock)<0}))
        throw Error('invalid_stock');
      return request('stock.write','/api/v2/product/update_stock',{},value,idempotencyKey);
    },
    async price(payload: unknown, idempotencyKey: string) {
      ready('price.write');
      const value=object(payload),rows=value.price_list;
      if(!positiveId(value.item_id)||!Array.isArray(rows)||!rows.length||rows.some(row=>{const item=object(row);
        return !modelId(item.model_id)||typeof item.original_price!=='number'||!Number.isFinite(item.original_price)||item.original_price<0}))
        throw Error('invalid_price');
      return request('price.write','/api/v2/product/update_price',{},value,idempotencyKey);
    },
    async createListing(payload: unknown,idempotencyKey:string){ready('listing.create');const value=object(payload);
      if(typeof value.item_name!=='string'||!value.item_name.trim()||!positiveId(value.category_id))throw Error('invalid_listing');
      return request('listing.create','/api/v2/product/add_item',{},value,idempotencyKey)},
    async editListing(payload: unknown,idempotencyKey:string){ready('listing.edit');const value=object(payload);
      if(!positiveId(value.item_id))throw Error('invalid_listing');
      return request('listing.edit','/api/v2/product/update_item',{},value,idempotencyKey)},
    async status(itemId:number,value:'active'|'paused',idempotencyKey:string){ready('listing.edit');if(!positiveId(itemId)||!['active','paused'].includes(value))throw Error('invalid_status');
      return request('listing.edit','/api/v2/product/unlist_item',{}, {item_list:[{item_id:itemId,unlist:value==='paused'}]},idempotencyKey)},
    async shipment(orderSn:string){const value=await request('shipping.read','/api/v2/logistics/get_tracking_number',
      {order_sn:orderSn,package_number:''});return{id:orderSn+':shipment',orderId:orderSn,status:'pending',substatus:null,
      tracking:value.tracking_number==null?null:String(value.tracking_number),carrier:null,updatedAt:null,providerStatus:'tracking',
      reviewRequired:false} satisfies NormalizedShipment},
  };
  return Object.assign(api,{async execute(command:ListingCommand){if(command.kind==='create'){await api.createListing(command.payload,command.idempotencyKey);return}
    const id=Number(command.listingId);
    if(command.kind==='price'){const variation=Number(command.variationId||0);await api.price({item_id:id,price_list:[{model_id:variation,original_price:command.priceMinor/100}]},command.idempotencyKey);return}
    if(command.kind==='status'){await api.status(id,command.status,command.idempotencyKey);return}
    await api.editListing({item_id:id,item_name:command.title,description:command.description,
      attribute_list:Object.entries(command.attributes).map(([attribute_id,value])=>({attribute_id,value_list:[{original_value_name:value}]}))},command.idempotencyKey)},
  }) satisfies MarketplaceProviderContract & typeof api;
}

function normalizeOrderStatus(value: unknown):OrderStatus {
  const status = String(value ?? '').toUpperCase();
  return ({ UNPAID: 'pending', READY_TO_SHIP: 'processing', PROCESSED: 'processing', SHIPPED: 'shipped',
    COMPLETED: 'delivered', IN_CANCEL: 'cancelled', CANCELLED: 'cancelled' } as Record<string,OrderStatus>)[status] ??
    'review_required';
}
function normalizeShipmentStatus(value: unknown):ShipmentStatus|null {
  const order = normalizeOrderStatus(value);
  return ({ pending: 'pending', processing: 'ready', shipped: 'shipped', delivered: 'delivered',
    cancelled: 'failed' } as Record<string,ShipmentStatus>)[order] ?? null;
}
const KNOWN_RETURN_STATUSES=new Set(['REQUESTED','PROCESSING','RETURNING','RECEIVED','ACCEPTED','REFUND_PAID','REJECTED','CANCELLED']);
function normalizeReturnStatus(value: unknown):ReturnStatus|null {
  const status = String(value ?? '').toUpperCase();
  return ({ REQUESTED: 'requested', PROCESSING: 'authorized', RETURNING: 'in_transit', RECEIVED: 'received',
    ACCEPTED: 'inspected', REFUND_PAID: 'inspected', REJECTED: 'rejected', CANCELLED: 'rejected' } as Record<string,ReturnStatus>)
    [status] ?? null;
}
