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

test('connects the application owner with client credentials without browser authorization', async () => {
  const { mercadoPagoOAuth } = await import('./index.ts');
  let connected;
  const store = {
    start: async () => assert.fail('own-account connection must not create an OAuth redirect'),
    consume: async () => null,
    connect: async () => assert.fail('own-account connection must not consume an authorization-code transaction'),
    connectOwn: async (org, account, actor, seller, grant) => {
      connected = { org, account, actor, seller, grant };
    },
    disconnect: async () => true,
    status: async () => ({ status: 'connected', capabilities: ['payment.read', 'refund.read'] }),
  };
  const service = mercadoPagoOAuth(config, store, async (url, init) => {
    if (url.endsWith('/users/me')) return Response.json({ id: 987654321 });
    const fields = JSON.parse(init.body);
    assert.deepEqual(fields, {
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: 'client_credentials',
    });
    return Response.json({ access_token: 'OWNER', expires_in: 21600, user_id: 987654321 });
  });

  assert.equal(await service.connectOwn('org', 'account', 'actor'), 'connected');
  assert.deepEqual(connected, {
    org: 'org', account: 'account', actor: 'actor', seller: '987654321',
    grant: { access_token: 'OWNER', expires_in: 21600, user_id: 987654321, grant_type: 'client_credentials' },
  });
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

test('start action connects the application owner without returning a browser URL', async () => {
  const { mercadoPagoHandler } = await import('./index.ts');
  const service = {
    connectOwn: async (org, account, actor) => {
      assert.deepEqual({ org, account, actor }, { org: 'org', account: 'account', actor: 'actor' });
      return 'connected';
    },
    start: async () => assert.fail('the own-account flow must not open OAuth authorization'),
    status: async () => ({ status: 'disconnected', capabilities: [] }),
    disconnect: async () => true,
  };
  const handler = mercadoPagoHandler(config, async () => ({ actor: 'actor', session: 'session' }), service);
  const response = await handler(new Request('https://example.test', {
    method: 'POST', body: JSON.stringify({ org: 'org', account: 'account', action: 'start' }),
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { connected: true });
});
