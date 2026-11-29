import test from 'node:test';
import assert from 'node:assert/strict';

test('Shopee stock and price mutations require verified contracts and explicit capabilities', async () => {
  const { provider } = await import('./shopee.ts');
  let writes = 0;
  await assert.rejects(provider({}, { stock: true, price: true }, async () => writes++).stock({}), /unverified/);
  const contract = {
    verifiedAt: '2026-11-29T00:00:00Z', host: 'https://partner.test', partnerId: '1',
    redirect: 'https://api.example.test/shopee/callback', scopes: ['shop'],
  };
  await assert.rejects(provider(contract, { stock: false, price: false }, async () => writes++).stock({}), /writes_disabled/);
  await assert.rejects(provider(contract, { stock: false, price: false }, async () => writes++).price({}), /writes_disabled/);
  assert.equal(writes, 0);
});
