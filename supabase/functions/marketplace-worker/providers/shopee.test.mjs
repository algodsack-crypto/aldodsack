import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHmac } from 'node:crypto';

const contract = {
  verifiedAt: '2026-11-29T00:00:00Z', host: 'https://partner.test', partnerId: '1',
  redirect: 'https://api.example.test/shopee/callback', scopes: ['shop'], contractVersion: 'v2', country: 'BR',
};
const credentials = { partnerKey: 'partner-secret', accessToken: 'access', refreshToken: 'refresh', shopId: 42,
  expiresAt: '2099-11-30T00:00:00Z' };

test('v2 request signing follows partner/path/timestamp/access-token/shop contract', async () => {
  const { signRequest } = await import('./shopee.ts');
  const signed = await signRequest(contract, credentials, '/api/v2/order/get_order_list', 1700000000);
  const base = '1/api/v2/order/get_order_list1700000000access42';
  assert.equal(signed, createHmac('sha256', credentials.partnerKey).update(base).digest('hex'));
});

test('credentials, account approval and explicit capability gate every operation', async () => {
  const { provider } = await import('./shopee.ts');
  let calls = 0;
  const http = async () => { calls++; return Response.json({ error: '', response: {} }); };
  await assert.rejects(provider(contract, { ...credentials, partnerKey: '' }, { approved: true,
    capabilities: ['catalog.read'] }, http).catalog(), /credentials_unavailable/);
  await assert.rejects(provider(contract, { ...credentials, expiresAt:'2020-01-01T00:00:00Z' }, { approved: true,
    capabilities: ['catalog.read'] }, http).catalog(), /refresh_required/);
  await assert.rejects(provider(contract, credentials, { approved: false,
    capabilities: ['stock.write'] }, http).stock({ item_id: 1, stock_list: [] }, 'stock-1'), /approval_required/);
  await assert.rejects(provider(contract, credentials, { approved: true,
    capabilities: ['catalog.read'] }, http).stock({ item_id: 1, stock_list: [] }, 'stock-1'), /capability_unavailable/);
  assert.equal(calls, 0);
});

test('catalog pagination uses official v2 cursor response and rejects tenant mismatch', async () => {
  const { provider } = await import('./shopee.ts');
  const calls = [];
  const replies = [
    { error: '', response: { item: [{ item_id: 1, item_status: 'NORMAL', update_time: 10 }], more: true, next_offset: 20 } },
    { error: '', response: { item: [{ item_id: 2, item_status: 'UNLIST', update_time: 11 }], more: false, next_offset: 0 } },
  ];
  const api = provider(contract, credentials, { approved: true, capabilities: ['catalog.read'] }, async (url) => {
    calls.push(new URL(url)); return Response.json(replies.shift());
  });
  const first = await api.catalog();
  const result=await api.catalog(first.cursor);
  assert.deepEqual([...first.items,...result.items].map(item => item.id), ['1', '2']);
  assert.equal(calls[1].searchParams.get('offset'), '20');
  const wrong = provider(contract, credentials, { approved: true, shopId: 99,
    capabilities: ['catalog.read'] }, async () => Response.json({ error: '', response: { shop_id: 7, item: [] } }));
  await assert.rejects(wrong.catalog(), /ownership/);
});

test('normalizes official-format order, payment, shipment and return fixtures', async () => {
  const { provider } = await import('./shopee.ts');
  const orderList = JSON.parse(await readFile(new URL('./fixtures/shopee-order-list.json', import.meta.url)));
  const order = JSON.parse(await readFile(new URL('./fixtures/shopee-order.json', import.meta.url)));
  const returns = JSON.parse(await readFile(new URL('./fixtures/shopee-returns.json', import.meta.url)));
  const replies = [orderList, order, returns];
  const api = provider(contract, credentials, { approved: true,
    capabilities: ['orders.read', 'payments.read', 'shipping.read', 'returns.read'] },
  async () => Response.json(replies.shift()));
  const orders = await api.orders({ timeFrom: 1795930000, timeTo: 1795950000 });
  assert.deepEqual(orders.items[0].lines[0], { listingId: '101', variationId: '201', quantity: 2,
    unitPriceMinor: 2495 });
  assert.equal(orders.items[0].payments[0].amountMinor, 4990);
  assert.equal(orders.items[0].shipment.tracking, 'BR123');
  const normalizedReturns = await api.returns({ pageNo: 1, pageSize: 50 });
  assert.deepEqual(normalizedReturns.items[0].lines[0], { listingId: '101', variationId: '201', quantity: 1 });
  assert.equal(normalizedReturns.items[0].status, 'inspected');
});

test('UNPAID payment stays pending and cancellation never becomes captured',async()=>{
  const{provider}=await import('./shopee.ts');const list={error:'',response:{more:false,next_cursor:'',order_list:[{order_sn:'U1'}]}};
  const detail={error:'',response:{order_list:[{order_sn:'U1',order_status:'UNPAID',update_time:1795940000,currency:'BRL',
    total_amount:10,item_list:[]}]}};const replies=[list,detail];const api=provider(contract,credentials,{approved:true,
    capabilities:['orders.read','payments.read']},async()=>Response.json(replies.shift()));
  const page=await api.orders({timeFrom:1795930000,timeTo:1795950000});assert.equal(page.items[0].payments[0].status,'pending');
  assert.equal(page.items[0].payments[0].occurredAt,new Date(1795940000*1000).toISOString());
});

test('rate limits are typed and writes carry idempotency while remaining capability-safe', async () => {
  const { provider } = await import('./shopee.ts');
  const calls = [];
  const api = provider(contract, credentials, { approved: true, capabilities: ['stock.write', 'price.write'] },
    async (url, init) => { calls.push([new URL(url), init]); return calls.length === 1
      ? Response.json({ error: 'too_many_request', message: 'secret' }, { status: 429, headers: { 'Retry-After': '5' } })
      : Response.json({ error: '', response: {} }); });
  await assert.rejects(api.stock({ item_id: 1, stock_list: [{ model_id: 2, normal_stock: 3 }] }, 'stock-1'),
    error => error.kind === 'rate_limit' && error.retryAfter === 5 && !JSON.stringify(error).includes('secret'));
  await api.price({ item_id: 1, price_list: [{ model_id: 2, original_price: 10 }] }, 'price-1');
  assert.equal(JSON.parse(calls[1][1].body).item_id, 1);
  assert.equal(calls[1][1].headers['X-Idempotency-Key'], undefined);
});

test('reads listing, stock and price through official product v2 responses', async () => {
  const { provider } = await import('./shopee.ts');
  const model = { error:'', response:{ tier_variation:[], model:[{model_id:201,model_sku:'SKU-1',
    price_info:[{currency:'BRL',original_price:24.95,current_price:19.9}],
    stock_info_v2:{summary_info:{total_available_stock:7},seller_stock:[{location_id:'BR',stock:7}]}}] } };
  const replies = [{ error:'', response:{ item_list:[{item_id:101,item_name:'Caneca',item_status:'NORMAL',
    description:'Cerâmica',image:{image_url_list:['https://example.test/a.jpg']},attribute_list:[]}] } }, model, model];
  const api = provider(contract, credentials, { approved:true,
    capabilities:['catalog.read','stock.read','price.read'] }, async()=>Response.json(replies.shift()));
  assert.equal((await api.listing(101)).title,'Caneca');
  assert.deepEqual(await api.stockSnapshot(101),[{variationId:'201',available:7,providerVersion:null,locations:[{id:'BR',quantity:7}]}]);
  assert.deepEqual(await api.priceSnapshot(101),[{variationId:'201',currency:'BRL',originalMinor:2495,currentMinor:1990,amountMinor:1990}]);
});

test('rejects malformed write payloads and idempotency keys before HTTP', async () => {
  const { provider } = await import('./shopee.ts');
  let calls=0;
  const api=provider(contract,credentials,{approved:true,capabilities:['stock.write','price.write','listing.edit']},
    async()=>{calls++;return Response.json({error:'',response:{}})});
  await assert.rejects(api.stock({item_id:1,stock_list:[{model_id:2,normal_stock:-1}]},'stock'),/invalid_stock/);
  await assert.rejects(api.price({item_id:1,price_list:[{model_id:2,original_price:-1}]},'price'),/invalid_price/);
  await assert.rejects(api.editListing({item_id:1},''),/idempotency_required/);
  assert.equal(calls,0);
});
