import test from 'node:test';
import assert from 'node:assert/strict';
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
  const items = [];
  for await (const listing of api.catalog()) items.push(listing.id);
  assert.deepEqual(items, ['MLB1']);
  assert.equal(calls[3][0], '/users/7/items/search');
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
