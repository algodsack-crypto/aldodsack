import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
async function fixture(responses, enabled = true) {
  const { provider } = await import('./mercado-livre.ts');
  const calls = [];
  const api = provider({ seller: '7', token: 'fixture', stockEnabled: enabled, listingEnabled: enabled }, async (url, init) => {
    calls.push([new URL(url).pathname, init]);
    const next = responses.shift();
    assert.ok(next);
    return Response.json(next[0], next[1]);
  });
  return { api, calls };
}
const item = { id: 'MLB1', seller_id: 7, available_quantity: 2, variations: [] };
test('legacy absolute write verifies quantity, capability, warnings and mismatch', async () => {
  for (
    const [reply, quantity, ok] of [[{}, 0, true], [{ warnings: ['ignored'] }, 0, false], [{}, 2, false]]
  ) {
    const { api, calls } = await fixture([[item], [reply], [{ ...item, available_quantity: quantity }]]);
    const write = api.stock('MLB1', {}, async () => 0);
    if (ok) await write;
    else await assert.rejects(write);
    assert.deepEqual(JSON.parse(calls[1][1].body), { available_quantity: 0 });
  }
  const { api, calls } = await fixture([], false);
  await assert.rejects(api.stock('MLB1', {}, async () => 2));
  assert.equal(calls.length, 0);
});
test('stale warehouse version refetches and recomputes, verifies authoritative location', async () => {
  const stock = (
    version,
    quantity,
  ) => [{ locations: [{ type: 'seller_warehouse', store_id: '1', network_node_id: 'n', quantity }] }, {
    headers: { 'x-version': version },
  }];
  const { api, calls } = await fixture([
    [{ ...item, user_product_id: 'MLBU1' }],
    stock('v1', 1),
    [{}, { status: 409 }],
    stock('v2', 2),
    [{}],
    stock('v3', 4),
  ]);
  let q = 2;
  await api.stock('MLB1', { product: 'MLBU1', store: '1', node: 'n' }, async () => ++q);
  assert.equal(calls[4][1].headers['x-version'], 'v2');
  assert.equal(JSON.parse(calls[4][1].body).locations[0].quantity, 4);
});
test('429 exposes scheduling delay, and cross-account orders fail closed', async () => {
  const { api } = await fixture([[{}, { status: 429, headers: { 'Retry-After': '6' } }], [{
    id: 1,
    seller: { id: 8 },
  }]]);
  await assert.rejects(api.order('1'), (e) => e.retryAfter === 6);
  await assert.rejects(api.order('1'), /ownership/);
});
test('scan cursor traverses seller catalog and verifies identity', async () => {
  const { api, calls } = await fixture([[{ id: 7 }], [{ results: ['MLB1'], scroll_id: 'next' }], [item], [{
    results: [],
  }]]);
  assert.equal(await api.identity(), '7');
  const page=await api.catalog();assert.deepEqual(page.items.map(listing=>listing.id),['MLB1']);
  assert.equal(calls[1][0], '/users/7/items/search');
});
test('legacy variation preserves siblings, accepts empty PUT response, verifies selected variant', async () => {
  const { provider } = await import('./mercado-livre.ts');
  const variants = [{ id: 11, available_quantity: 3 }, { id: 12, available_quantity: 4 }];
  const snapshots = [variants, [{ ...variants[0], available_quantity: 8 }, variants[1]]];
  const api = provider({ token: 'fixture', stockEnabled: true, seller: '7' }, async (url, init) => {
    if (init.method === 'PUT') {
      assert.deepEqual(JSON.parse(init.body).variations, [{ id: 11, available_quantity: 8 }, { id: 12 }]);
      return new Response(null, { status: 204 });
    }
    return Response.json({ ...item, variations: snapshots.shift() });
  });
  await api.stock('MLB1', { variation: '11' }, async () => 8);
});
test('provider warning cause fails verification even when quantity matches', async () => {
  const { api } = await fixture([[item], [{ cause: [{ type: 'warning' }] }], [item]]);
  await assert.rejects(api.stock('MLB1', {}, async () => 2), /stock_unverified/);
});

test('listing price and status writes verify the authoritative item',async()=>{
  const priced={...item,price:12.34,status:'active'};
  const paused={...priced,status:'paused'};
  const {api,calls}=await fixture([[item],[{}],[priced],[priced],[{}],[paused],[paused]]);
  assert.equal((await api.price('MLB1',12.34)).price,12.34);
  assert.equal((await api.status('MLB1','paused')).status,'paused');
  assert.deepEqual(JSON.parse(calls[1][1].body),{price:12.34});
  assert.deepEqual(JSON.parse(calls[4][1].body),{status:'paused'});
  await api.status('MLB1','paused');
  assert.equal(calls.filter(([,init])=>init.method==='PUT').length,2);
});

test('listing edit sends the supported item and description contracts and verifies them',async()=>{
  const edited={...item,title:'Caneca azul',price:31.5,status:'paused',pictures:[{source:'https://example.com/a.jpg'}],
    attributes:[{id:'COLOR',value_name:'Azul'}],variations:[]};
  const {api,calls}=await fixture([[item],[{}],[{}],[edited],[{plain_text:'Cerâmica'}]]);
  const result=await api.edit('MLB1',{title:'Caneca azul',description:'Cerâmica',images:['https://example.com/a.jpg'],
    attributes:{COLOR:'Azul'},variations:[],price_minor:3150,status:'paused'});
  assert.equal(result.title,'Caneca azul');
  assert.deepEqual(JSON.parse(calls[1][1].body),{title:'Caneca azul',pictures:[{source:'https://example.com/a.jpg'}],
    attributes:[{id:'COLOR',value_name:'Azul'}],variations:[],price:31.5,status:'paused'});
  assert.equal(calls[2][0],'/items/MLB1/description');
  assert.deepEqual(JSON.parse(calls[2][1].body),{plain_text:'Cerâmica'});
});

test('listing edit omits price when the command did not request a price change',async()=>{
  const edited={...item,title:'Caneca azul',status:'active',pictures:[],attributes:[],variations:[]};
  const {api,calls}=await fixture([[item],[{}],[{}],[edited],[{plain_text:'Cerâmica'}]]);
  await api.edit('MLB1',{title:'Caneca azul',description:'Cerâmica',images:[],attributes:{},variations:[],status:'active'});
  assert.deepEqual(JSON.parse(calls[1][1].body),{title:'Caneca azul',pictures:[],attributes:[],variations:[],status:'active'});
});

test('warehouse stock binds a migrated variant to its own User Product', async () => {
  const listing = { ...item, user_product_id: 'MLBU1', variations: [{ id: 11, user_product_id: 'MLBU2' }] };
  const location = { type: 'seller_warehouse', store_id: 1, network_node_id: 'n', quantity: 3 };
  const snapshot = [{ locations: [location] }, { headers: { 'x-version': '1' } }];
  const { api, calls } = await fixture([[listing], snapshot, [{}], snapshot]);
  await api.stock('MLB1', { variation: '11', product: 'MLBU2', store: '1', node: 'n' }, async () => 3);
  assert.equal(calls[2][0], '/user-products/MLBU2/stock/type/seller_warehouse');
  const wrong = await fixture([[listing]]);
  await assert.rejects(
    wrong.api.stock('MLB1', { variation: '11', product: 'MLBU1', store: '1', node: 'n' }, async () => 3),
    /invalid_location/,
  );
  assert.equal(wrong.calls.length, 1);
});

test('warehouse discovery resolves the selected User Product and normalizes every location', async () => {
  const listing = { ...item, user_product_id: 'MLBU1', variations: [{ id: 11, user_product_id: 'MLBU2' }] };
  const { api, calls } = await fixture([[listing], [{ locations: [
    { type: 'seller_warehouse', store_id: 1, network_node_id: 'seller-node', quantity: 84 },
    { type: 'fulfillment', store_id: '9', network_node_id: 'full-node', quantity: 12 },
  ] }]]);
  assert.deepEqual(await api.warehouseLocations('MLB1', '11'), {
    product: 'MLBU2',
    locations: [
      { type: 'seller_warehouse', store: '1', node: 'seller-node', quantity: 84 },
      { type: 'fulfillment', store: '9', node: 'full-node', quantity: 12 },
    ],
  });
  assert.equal(calls[1][0], '/user-products/MLBU2/stock');
});

test('warehouse discovery rejects missing products and malformed provider locations', async () => {
  const listing = { ...item, user_product_id: 'MLBU1', variations: [{ id: 11, user_product_id: 'MLBU2' }] };
  const missing = await fixture([[listing]]);
  await assert.rejects(missing.api.warehouseLocations('MLB1', '12'), /invalid_location/);
  assert.equal(missing.calls.length, 1);
  const malformed = await fixture([[listing], [{ locations: [
    { type: 'seller_warehouse', store_id: 1, network_node_id: '', quantity: -1 },
  ] }]]);
  await assert.rejects(malformed.api.warehouseLocations('MLB1'), /invalid_location/);
});

test('warehouse discovery identifies a legacy listing as unsupported without hiding malformed User Products',async()=>{
  const legacy=await fixture([[item]]);
  await assert.rejects(legacy.api.warehouseLocations('MLB1'),/unsupported_stock/);
});

test('user product stock discovers its only seller warehouse without treating it as Full', async () => {
  const listing = { ...item, user_product_id: 'MLBU1', tags: ['user_product_listing'] };
  const before = [{
    locations: [
      { type: 'seller_warehouse', store_id: 1, network_node_id: 'seller-node', quantity: 84 },
      { type: 'fulfillment', store_id: 9, network_node_id: 'full-node', quantity: 12 },
    ],
  }, { headers: { 'x-version': 'v1' } }];
  const after = [{
    locations: [
      { type: 'seller_warehouse', store_id: 1, network_node_id: 'seller-node', quantity: 208 },
      { type: 'fulfillment', store_id: 9, network_node_id: 'full-node', quantity: 12 },
    ],
  }, { headers: { 'x-version': 'v2' } }];
  const { api, calls } = await fixture([[listing], before, [{}], after]);
  await api.stock('MLB1', {}, async () => 208);
  assert.equal(calls[1][0], '/user-products/MLBU1/stock');
  assert.equal(calls[2][0], '/user-products/MLBU1/stock/type/seller_warehouse');
  assert.deepEqual(JSON.parse(calls[2][1].body), {
    locations: [{ store_id: 1, network_node_id: 'seller-node', quantity: 208 }],
  });
});

test('user product stock maps and writes the default selling address location', async () => {
  const listing = { ...item, user_product_id: 'MLBU1', tags: ['user_product_listing'] };
  const before = [{ locations: [{ type: 'selling_address', quantity: 84 }] }, { headers: { 'x-version': 'v1' } }];
  const after = [{ locations: [{ type: 'selling_address', quantity: 208 }] }, { headers: { 'x-version': 'v2' } }];
  const discovered = await fixture([[listing], before]);
  assert.deepEqual(await discovered.api.warehouseLocations('MLB1'), { product: 'MLBU1', locations: [
    { type: 'selling_address', store: 'selling_address', node: 'default', quantity: 84 },
  ] });
  const { api, calls } = await fixture([[listing], [{}], after]);
  await api.stock('MLB1', { product: 'MLBU1', store: 'selling_address', node: 'default' }, async () => 208);
  assert.equal(calls[1][0], '/items/MLB1');
  assert.deepEqual(JSON.parse(calls[1][1].body), { available_quantity: 208 });
});

test('selling address stock tolerates delayed User Product propagation', async () => {
  const listing = { ...item, user_product_id: 'MLBU1', tags: ['user_product_listing'] };
  const stale = [{ locations: [{ type: 'selling_address', quantity: 84 }] }];
  const current = [{ locations: [{ type: 'selling_address', quantity: 208 }] }];
  const { api, calls } = await fixture([[listing], [{}], stale, current]);
  await api.stock('MLB1', { product: 'MLBU1', store: 'selling_address', node: 'default' }, async () => 208);
  assert.equal(calls.filter(([path]) => path === '/user-products/MLBU1/stock').length, 2);
});

test('selling address stock verifies the listing when User Product propagation remains stale', async () => {
  const listing = { ...item, user_product_id: 'MLBU1', tags: ['user_product_listing'] };
  const stale = [{ locations: [{ type: 'selling_address', quantity: 84 }] }];
  const { api, calls } = await fixture([
    [listing], [{}], stale, stale, stale, stale, stale,
    [{ ...listing, available_quantity: 208 }],
  ]);
  await api.stock('MLB1', { product: 'MLBU1', store: 'selling_address', node: 'default' }, async () => 208);
  assert.equal(calls.at(-1)[0], '/items/MLB1');
});

test('normalizes order payments, refunds, shipment and return without crossing seller accounts', async () => {
  const order = JSON.parse(await readFile(new URL('./fixtures/mercado-livre-order.json', import.meta.url)));
  const shipment = { id: 7001, sender_id: 7, status: 'delivered', substatus: 'delivered',
    tracking_number: 'BR123', tracking_method: 'Expresso', date_last_updated: '2026-11-29T13:00:00Z' };
  const claim = { id: 5001, seller_id: 7, resource_id: 9001, status: 'closed', type: 'return',
    date_created: '2026-11-29T12:30:00Z', last_updated: '2026-11-29T13:30:00Z' };
  const { api } = await fixture([[order], [shipment], [claim]]);
  const normalized = await api.order('9001');
  assert.deepEqual(normalized.payments[0], { id: '6001', status: 'captured', amountMinor: 4990,
    currency: 'BRL', occurredAt: '2026-11-29T11:59:00.000Z' });
  assert.equal(normalized.lines[0].unitPriceMinor,2495);
  assert.deepEqual(normalized.refunds[0], { id: '6001:refund', paymentId: '6001', amountMinor: 1000,
    currency: 'BRL', occurredAt: '2026-11-29T12:00:00.000Z' });
  assert.deepEqual(await api.shipment('7001'), { id: '7001', orderId: null, status: 'delivered',
    substatus: 'delivered', tracking: 'BR123', carrier: 'Expresso', updatedAt: '2026-11-29T13:00:00Z',
    providerStatus:'delivered',reviewRequired:false });
  assert.deepEqual(await api.returnRecord('5001'), { id: '5001', orderId: '9001', status: 'inspected',
    reason: null, createdAt: '2026-11-29T12:30:00Z', updatedAt: '2026-11-29T13:30:00Z', lines: [],
    providerStatus:'closed',reviewRequired:false });
  const foreign = await fixture([[{ ...shipment, sender_id: 8 }]]);
  await assert.rejects(foreign.api.shipment('7001'), /ownership/);
});

test('capability-safe listing creation uses idempotency and rejects unavailable operations before HTTP', async () => {
  const { provider } = await import('./mercado-livre.ts');
  const calls = [];
  const api = provider({ seller: '7', token: 'fixture', stockEnabled: true, listingEnabled: true,
    capabilities: ['listing.create'] }, async (url, init) => {
    calls.push([url, init]);
    return Response.json({ id: 'MLB2', seller_id: 7, title: 'Caneca' });
  });
  assert.equal((await api.create({ title: 'Caneca', category_id: 'MLB123', price: 10, currency_id: 'BRL',
    available_quantity: 1, buying_mode: 'buy_it_now', condition: 'new', listing_type_id: 'gold_special' }, 'create-1')).id, 'MLB2');
  assert.equal(calls[0][1].method, 'POST');
  assert.equal(calls[0][1].headers['X-Idempotency-Key'], 'create-1');
  await assert.rejects(api.price('MLB2', 11), /capability_unavailable/);
  await assert.rejects(api.refund('6001', 100, 'refund-1'), /capability_unavailable/);
  assert.equal(calls.length, 1);
});

test('read capabilities expose normalized listing stock and price snapshots', async () => {
  const { api } = await fixture([[{ ...item, title:'Caneca', price:12.34, currency_id:'BRL', status:'active',
    variations:[{id:11,available_quantity:4,price:11.5}] }],
  [{ ...item, price:12.34, currency_id:'BRL', variations:[{id:11,available_quantity:4,price:11.5}] }],
  [{ ...item, price:12.34, currency_id:'BRL', variations:[{id:11,available_quantity:4,price:11.5}] }]]);
  assert.equal((await api.listing('MLB1')).title,'Caneca');
  assert.deepEqual(await api.stockSnapshot('MLB1'),[{variationId:'11',available:4,providerVersion:null}]);
  assert.deepEqual(await api.priceSnapshot('MLB1'),[{variationId:'11',amountMinor:1150,currency:'BRL'}]);
});

test('order search scans the seller period and returns an offset cursor', async () => {
  const { provider } = await import('./mercado-livre.ts');
  const calls = [];
  const api = provider({ seller: '7', token: 'token', stockEnabled: false, capabilities: ['orders.read'] },
    async url => {
      calls.push(String(url));
      if (String(url).includes('/orders/search?')) return Response.json({
        results: [11,12].map(id=>({id,seller:{id:7},status:'paid',currency_id:'BRL',
          last_updated:'2026-12-07T12:00:00Z',payments:[],order_items:[]})),
        paging: { offset: 0, limit: 2, total: 3 },
      });
      const id = String(url).split('/').at(-1);
      return Response.json({ id: Number(id), seller: { id: 7 }, status: 'paid', currency_id: 'BRL',
        last_updated: '2026-12-07T12:00:00Z', payments: [], order_items: [] });
    });
  const page = await api.orders({ timeFrom: 1796612400000, timeTo: 1796698800000 });
  assert.deepEqual(page.items.map(item => item.id), ['11', '12']);
  assert.equal(page.cursor, '2');
  assert.equal(calls.length,1,'a busca não deve refazer uma chamada HTTP por pedido');
  const search = new URL(calls[0]);
  assert.equal(search.searchParams.get('seller'), '7');
  assert.equal(search.searchParams.get('order.date_created.from'), '2026-12-07T03:00:00.000Z');
  assert.equal(search.searchParams.get('order.date_created.to'), '2026-12-08T03:00:00.000Z');
});

test('shipment and return statuses are bounded and rejected semantics are preserved',async()=>{
  const unknownShipment={id:7001,sender_id:7,status:'mystery',substatus:'carrier_review',date_last_updated:'2026-11-29T13:00:00Z'};
  const rejectedReturn={id:5001,seller_id:7,resource_id:9001,status:'cancelled',reason_id:'seller_rejected',
    date_created:'2026-11-29T12:30:00Z',last_updated:'2026-11-29T13:30:00Z',items:[]};
  const unknownReturn={...rejectedReturn,id:5002,status:'mystery'};
  const{api}=await fixture([[unknownShipment],[rejectedReturn],[unknownReturn]]);
  const shipment=await api.shipment('7001');
  assert.equal(shipment.status,null);assert.equal(shipment.reviewRequired,true);assert.equal(shipment.providerStatus,'mystery');
  const returned=await api.returnRecord('5001');
  assert.equal(returned.status,'rejected');assert.equal(returned.reviewRequired,false);assert.equal(returned.providerStatus,'cancelled');
  const review=await api.returnRecord('5002');
  assert.equal(review.status,null);assert.equal(review.reviewRequired,true);assert.equal(review.providerStatus,'mystery');
});

test('absent, null and blank shipment and return statuses preserve their review reason',async()=>{
  const shipments=[
    {id:7101,sender_id:7,date_last_updated:'2026-11-29T14:00:00Z'},
    {id:7102,sender_id:7,status:null,date_last_updated:'2026-11-29T14:01:00Z'},
    {id:7103,sender_id:7,status:'  ',date_last_updated:'2026-11-29T14:02:00Z'},
  ];
  const returns=[
    {id:5101,seller_id:7,resource_id:9001,items:[]},
    {id:5102,seller_id:7,resource_id:9001,status:null,items:[]},
    {id:5103,seller_id:7,resource_id:9001,status:'  ',items:[]},
  ];
  const{api}=await fixture([...shipments.map(value=>[value]),...returns.map(value=>[value])]);
  const normalizedShipments=[];for(const value of shipments)normalizedShipments.push(await api.shipment(String(value.id)));
  const normalizedReturns=[];for(const value of returns)normalizedReturns.push(await api.returnRecord(String(value.id)));
  assert.deepEqual(normalizedShipments.map(value=>[value.status,value.reviewRequired,value.providerStatus,value.reviewReason]),[
    [null,true,null,'status_missing'],[null,true,null,'status_null'],[null,true,'  ','status_blank'],
  ]);
  assert.deepEqual(normalizedReturns.map(value=>[value.status,value.reviewRequired,value.providerStatus,value.reviewReason]),[
    [null,true,null,'status_missing'],[null,true,null,'status_null'],[null,true,'  ','status_blank'],
  ]);
});
