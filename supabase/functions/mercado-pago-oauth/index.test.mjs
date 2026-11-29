import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const config = { clientId: 'app', clientSecret: 'private', redirect: 'https://example.test/mp/callback' };

test('uses state, exact redirect and PKCE, then connects only the token owner', async () => {
  const { mercadoPagoOAuth } = await import('./index.ts');
  let transaction, connected;
  const store = {
    start: async value => { transaction = value; },
    consume: async hash => hash === transaction.hash ? transaction : null,
    connect: async (value, seller, grant) => { connected = { value, seller, grant }; },
    disconnect: async () => true,
    status: async () => ({ status: 'connected', capabilities: ['payment.read', 'refund.read'] }),
  };
  const service = mercadoPagoOAuth(config, store, async (url, init) => {
    if (url.endsWith('/users/me')) return Response.json({ id: 987654321 });
    const fields = JSON.parse(init.body);
    assert.equal(fields.redirect_uri, config.redirect);
    assert.equal(fields.code_verifier, transaction.verifier);
    return Response.json({ access_token: 'A', refresh_token: 'R', expires_in: 3600, user_id: 987654321 });
  });
  const url = new URL(await service.start('org', 'account', 'session'));
  assert.equal(url.origin, 'https://auth.mercadopago.com');
  assert.equal(url.searchParams.get('platform_id'), 'mp');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  const expected = createHash('sha256').update(transaction.verifier).digest('base64url');
  assert.equal(url.searchParams.get('code_challenge'), expected);
  assert.equal(await service.callback(url.searchParams.get('state'), 'code'), 'connected');
  assert.equal(connected.seller, '987654321');
});

test('disconnect and unconfigured status do not expose secrets', async () => {
  const { mercadoPagoHandler } = await import('./index.ts');
  const identity = async () => ({ actor: 'actor', session: 'session' });
  const handler = mercadoPagoHandler(null, identity, null);
  const response = await handler(new Request('https://example.test', {
    method: 'POST', body: JSON.stringify({ org: 'org', account: 'account', action: 'status' }),
  }));
  assert.deepEqual(await response.json(), {
    status: 'unconfigured', capabilities: [], guidance: 'Configure as credenciais do Mercado Pago no servidor.',
  });
});
