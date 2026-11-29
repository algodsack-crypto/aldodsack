import test from 'node:test';
import assert from 'node:assert/strict';

test('Shopee authorization is blocked until the official contract is verified', async () => {
  const { authorization } = await import('./index.ts');
  assert.throws(() => authorization({}, () => ''), /shopee_contract_unverified/);
  const contract = {
    verifiedAt: '2026-11-29T00:00:00Z', host: 'https://partner.test', partnerId: '1',
    redirect: 'https://api.example.test/shopee/callback', scopes: ['shop'],
  };
  const result = authorization(contract, (state) => `https://partner.test/auth?state=${state}`);
  assert.match(result.url, /^https:\/\/partner\.test\/auth\?state=/);
});
