import test from 'node:test';
import assert from 'node:assert/strict';

test('maps Mercado Livre OAuth scopes to operational capabilities', async () => {
  const { capabilitiesFromScope } = await import('./store.ts');

  assert.deepEqual(capabilitiesFromScope('offline_access read write'), [
    'catalog.read',
    'orders.read',
    'stock.read',
    'price.read',
    'shipping.read',
    'returns.read',
    'payments.read',
    'stock.write',
    'price.write',
    'listing.create',
    'listing.edit',
    'payments.refund',
  ]);
  assert.deepEqual(capabilitiesFromScope('read'), [
    'catalog.read',
    'orders.read',
    'stock.read',
    'price.read',
    'shipping.read',
    'returns.read',
    'payments.read',
  ]);
  assert.deepEqual(capabilitiesFromScope('offline_access'), []);
});
