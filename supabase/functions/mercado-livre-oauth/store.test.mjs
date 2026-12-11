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

test('stores Mercado Livre capabilities as a JSON array', async () => {
  const { oauthStore } = await import('./store.ts');
  let capabilities;
  const sql = (strings, ...values) => {
    const query = strings.join('?');
    if (query.includes('returning token_ref')) return [{ token_ref: 'token' }];
    if (query.includes("set status='connected'")) capabilities = values[0];
    return [];
  };
  sql.json = value => value;
  const db = Object.assign(sql, { begin: callback => callback(sql) });
  const vault = { seal: async () => 'cipher' };

  await oauthStore(db, vault).connect(
    { org: 'org', account: 'account', session: 'actor/session', hash: 'hash', verifier: 'v', expires: 1 },
    '12',
    { access_token: 'A', refresh_token: 'R', expires_in: 120, user_id: 12, scope: 'read write' },
  );

  assert.ok(Array.isArray(capabilities));
  assert.equal(capabilities.at(-1), 'payments.refund');
});

test('releases a transient token rotation without expiring the account', async () => {
  const { rotationStore } = await import('./store.ts');
  const state = { rotation: null, recovery: false, status: 'connected' };
  const db = (strings, ...values) => {
    const query = strings.join('?');
    if (query.includes('set rotation=') && query.includes('recovery=true')) {
      state.rotation = values[0];
      state.recovery = true;
      return [{ cipher: 'cipher' }];
    }
    if (query.includes('set rotation=null,recovery=false') && values.at(-1) === state.rotation) {
      state.rotation = null;
      state.recovery = false;
      return [{ account: 'account' }];
    }
    if (query.includes("set status='expired'")) state.status = 'expired';
    return [];
  };
  const vault = { open: async () => ({ refresh_token: 'refresh' }) };
  const store = rotationStore(db, vault, 'org', 'seller');

  assert.equal(await store.reserve('account'), 'refresh');
  await store.release('account');

  assert.deepEqual(state, { rotation: null, recovery: false, status: 'connected' });
});
