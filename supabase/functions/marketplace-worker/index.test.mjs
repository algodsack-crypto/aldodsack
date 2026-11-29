import test from 'node:test';
import assert from 'node:assert/strict';
test('order notifications refetch authoritative state and retain only normalized fields', async () => {
  const { dispatch } = await import('./index.ts');
  const { provider } = await import('./providers/mercado-livre.ts');
  const order = {
    id: 1,
    seller: { id: 7 },
    buyer: { email: 'private' },
    status: 'paid',
    last_updated: '2026-01-01T00:00:00Z',
    pack_id: 2,
    payments: [{ id: 3, status: 'approved' }],
    order_items: [{ item: { id: 'MLB1', variation_id: null }, quantity: 2 }],
  };
  const api = provider({ seller: '7', token: 'fixture' }, async () => Response.json(order));
  const seen = [];
  await dispatch(['orders_v2', '/orders/1', 'delivery'], api, { order: (o) => seen.push(o) });
  assert.deepEqual(seen, [{
    id: '1',
    status: 'paid',
    updated: order.last_updated,
    pack: 2,
    payments: order.payments,
    lines: [{ listing: 'MLB1', variation: '', quantity: 2 }],
  }]);
});
