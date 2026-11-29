import test from 'node:test';
import assert from 'node:assert/strict';

test('Shopee Push is disabled by default and requires signature verification before persistence', async () => {
  const { receiver } = await import('./index.ts');
  let writes = 0;
  const request = () => new Request('https://example.test', { method: 'POST', body: '{}' });
  assert.equal((await receiver({}, async () => true, async () => writes++)(request())).status, 503);
  const contract = {
    verifiedAt: '2026-11-29T00:00:00Z', host: 'https://partner.test', partnerId: '1',
    redirect: 'https://api.example.test/shopee/callback', scopes: ['shop'],
  };
  assert.equal((await receiver(contract, async () => false, async () => writes++)(request())).status, 403);
  assert.equal(writes, 0);
  assert.equal((await receiver(contract, async () => true, async () => writes++)(request())).status, 200);
  assert.equal(writes, 1);
});
