import test from 'node:test';
import assert from 'node:assert/strict';

test('runtime creates the explicit order link through the trusted idempotent resolver', async () => {
  const { createOrderLinkResolver } = await import('./mercado-pago-runtime.ts');
  const calls = [];
  const query = async (...values) => {
    calls.push(values);
    return [{ channel: 'ML', external_order_id: 'ORDER-42' }];
  };
  const resolve = createOrderLinkResolver(query, { org: 'org', account: 'mp' });
  assert.deepEqual(await resolve('PAYMENT-REF', 'ML', 'marketplace'), [
    { channel: 'ML', external_order_id: 'ORDER-42' },
  ]);
  assert.deepEqual(calls[0], ['org', 'mp', 'PAYMENT-REF', 'ML', 'marketplace']);
});
