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

test('runtime renews own-account grants with client credentials instead of a refresh token', async () => {
  const { renewMercadoPagoGrant } = await import('./mercado-pago-runtime.ts');
  let body;
  const grant = await renewMercadoPagoGrant(
    { clientId: 'app', clientSecret: 'private' },
    { grant_type: 'client_credentials' },
    async (_url, init) => {
      body = JSON.parse(init.body);
      return Response.json({ access_token: 'OWNER', expires_in: 21600, user_id: 987654321 });
    },
  );
  assert.equal(body.grant_type, 'client_credentials');
  assert.equal(grant.grant_type, 'client_credentials');
});
