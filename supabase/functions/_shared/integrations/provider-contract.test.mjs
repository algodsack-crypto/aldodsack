import test from 'node:test';
import assert from 'node:assert/strict';

test('capabilities are per account and never inferred from provider name', async () => {
  const { capabilities, CAPABILITIES } = await import('./provider-contract.ts');
  const account = capabilities({ provider: 'Shopee', country: 'BR', contractVersion: 'v2', approved: false,
    capabilities: ['catalog.read', 'stock.write', 'unknown'] });
  assert.deepEqual(account.enabled, []);
  assert.equal(account.unavailable['stock.write'], 'approval_required');
  assert.equal(CAPABILITIES.includes('unknown'), false);
  const approved = capabilities({ provider: 'Shopee', country: 'BR', contractVersion: 'v2', approved: true,
    capabilities: ['catalog.read'] });
  assert.deepEqual(approved.enabled, ['catalog.read']);
  assert.equal(approved.unavailable['stock.write'], 'not_granted');
});

test('provider errors are typed, retry-aware and sanitized', async () => {
  const { failureFromResponse } = await import('./provider-contract.ts');
  const rate = failureFromResponse(429, 'secret body', '9');
  assert.deepEqual({ kind: rate.kind, retryable: rate.retryable, retryAfter: rate.retryAfter },
    { kind: 'rate_limit', retryable: true, retryAfter: 9 });
  assert.equal(JSON.stringify(rate).includes('secret'), false);
  assert.equal(failureFromResponse(401, 'token').kind, 'auth');
  assert.equal(failureFromResponse(422, 'payload').kind, 'permanent');
});
