import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

const contract = { verifiedAt: '2026-11-29T00:00:00Z', host: 'https://partner.test', partnerId: '1',
  redirect: 'https://api.example.test/shopee/callback', scopes: ['shop'], contractVersion: 'v2', country: 'BR' };

test('Shopee v2 authorization is signed, state-bound and blocked until official contract is verified', async () => {
  const { authorization } = await import('./index.ts');
  await assert.rejects(authorization({}, 'secret', 1700000000), /shopee_contract_unverified/);
  const result = await authorization(contract, 'secret', 1700000000, () => 'state-fixture');
  const url = new URL(result.url);
  assert.equal(result.state, 'state-fixture');
  assert.equal(url.pathname, '/api/v2/shop/auth_partner');
  assert.equal(url.searchParams.get('sign'), createHmac('sha256', 'secret')
    .update('1/api/v2/shop/auth_partner1700000000').digest('hex'));
  assert.match(url.searchParams.get('redirect'), /state=state-fixture/);
});

test('token exchange, refresh and disconnect validate shop ownership and erase local credentials', async () => {
  const { tokenLifecycle } = await import('./index.ts');
  let saved, removed = 0;
  const lifecycle = tokenLifecycle(contract, 'secret', {
    save: async grant => { saved = grant; },
    remove: async () => { removed++; },
  }, async () => Response.json({ error: '', access_token: 'A', refresh_token: 'R', expire_in: 3600,
    shop_id_list: [42], request_id: 'fixture' }));
  await lifecycle.exchange('code', 42, 1700000000);
  assert.equal(saved.shopId, 42);
  await lifecycle.refresh({ ...saved, refreshToken: 'R' }, 1700000001);
  await assert.rejects(lifecycle.exchange('code', 99, 1700000002), /ownership/);
  await lifecycle.disconnect();
  assert.equal(removed, 1);
});
