import test from 'node:test';
import assert from 'node:assert/strict';

const contract = { verifiedAt: '2026-11-29T00:00:00Z', host: 'https://partner.test', partnerId: '1',
  redirect: 'https://api.example.test/shopee/callback', scopes: ['shop'], contractVersion: 'v2', country: 'BR' };

test('Shopee Push requires verified signature, fresh timestamp and one-time event before persistence', async () => {
  const { receiver } = await import('./index.ts');
  let writes = 0;
  const seen = new Set();
  const request = (id = 'event-1', timestamp = '1700000000') => new Request('https://example.test', { method: 'POST',
    headers: { 'x-shopee-event-id': id, 'x-shopee-timestamp': timestamp }, body: '{"shop_id":42}' });
  const handle = receiver(contract, async () => true, async (_raw, id) => {
    if (seen.has(id)) return false; seen.add(id); writes++; return true;
  }, () => 1700000100);
  assert.equal((await receiver({}, async () => true, async () => true)(request())).status, 503);
  assert.equal((await receiver(contract, async () => false, async () => true)(request())).status, 403);
  assert.equal((await handle(request())).status, 200);
  assert.equal((await handle(request())).status, 409);
  assert.equal((await handle(request('old', '1699990000'))).status, 403);
  assert.equal(writes, 1);
});

test('Shopee Push rejects malformed and oversized payloads', async () => {
  const { receiver } = await import('./index.ts');
  const handle = receiver(contract, async () => true, async () => true, () => 1700000000);
  const headers = { 'x-shopee-event-id': 'event', 'x-shopee-timestamp': '1700000000' };
  assert.equal((await handle(new Request('https://example.test', { method: 'POST', headers, body: 'x'.repeat(262145) }))).status, 413);
  assert.equal((await handle(new Request('https://example.test', { method: 'POST', headers, body: '{' }))).status, 400);
});
