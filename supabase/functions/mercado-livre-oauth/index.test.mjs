import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const config = { clientId: 'app', clientSecret: 'fixture', redirect: 'https://example.test/callback' };
const digest = (s, fmt) => createHash('sha256').update(s).digest(fmt);
async function fixture() {
  const { oauth } = await import('./index.ts');
  let transaction, calls = 0, grant, used = false;
  const store = {
    async start(t) {
      transaction = t;
    },
    async consume(hash) {
      if (transaction?.hash !== hash || transaction.expires <= Date.now()) return null;
      const t = transaction;
      transaction = null;
      return t;
    },
    async connect(t, s, g) {
      assert.equal(s, '12');
      grant = g;
    },
    async redeem(session) {
      if (session !== 'session' || used || !grant) return false;
      used = true;
      return true;
    },
  };
  const service = oauth(config, store, async (url, init) => {
    calls++;
    if (url.endsWith('/users/me')) return Response.json({ id: 12 });
    assert.equal(init.body.get('redirect_uri'), config.redirect);
    assert.equal(init.body.get('code_verifier'), verifier);
    if (init.body.get('code') === 'bad') return Response.json({ secret: 'sensitive' }, { status: 400 });
    return Response.json({ access_token: 'A', refresh_token: 'R', expires_in: 120, user_id: 12 });
  });
  const start = new URL(await service.start('org', 'account', 'session'));
  const { verifier } = transaction;
  return { service, start, verifier, transaction, calls: () => calls };
}
test('PKCE, exact redirect, hashed state, mismatch, replay and session-bound handoff', async () => {
  const { service, start, transaction, verifier, calls } = await fixture();
  const p = start.searchParams, state = p.get('state');
  assert.equal(transaction.hash, digest(state, 'hex'));
  assert.equal(p.get('code_challenge_method'), 'S256');
  assert.equal(p.get('code_challenge'), digest(verifier, 'base64url'));
  assert.equal(p.get('redirect_uri'), config.redirect);
  await assert.rejects(service.callback('wrong', 'ok'));
  assert.equal(calls(), 0);
  assert.equal(await service.callback(state, 'ok'), 'connected');
  await assert.rejects(service.callback(state, 'ok'));
  assert.equal(await service.status('other'), false);
  assert.equal(await service.status('session'), true);
  assert.equal(await service.status('session'), false);
});
test('expiry and exchange failures expose no provider body', async () => {
  const f = await fixture();
  f.transaction.expires = 0;
  await assert.rejects(f.service.callback(f.start.searchParams.get('state'), 'ok'));
  assert.equal(f.calls(), 0);
  const g = await fixture();
  await assert.rejects(
    g.service.callback(g.start.searchParams.get('state'), 'bad'),
    (e) => e.message === 'provider_error',
  );
});
test('rotation reserves once, lost response requires recovery', async () => {
  const { rotate } = await import('./index.ts');
  let phase = 'ready', calls = 0;
  const store = {
    async reserve() {
      if (phase !== 'ready') return null;
      phase = 'rotating';
      return 'old';
    },
    async recover() {
      phase = 'recovery';
    },
    async replace() {
      assert.fail();
    },
  };
  const run = () =>
    rotate(config, store, 'account', async () => {
      calls++;
      throw Error('sensitive');
    });
  await Promise.allSettled([run(), run()]);
  assert.equal(calls, 1);
  assert.equal(phase, 'recovery');
});
test('rotation releases its lease for an explicit transient provider failure', async () => {
  const { rotate } = await import('./index.ts');
  let phase = 'ready';
  const store = {
    async reserve() {
      phase = 'rotating';
      return 'old';
    },
    async replace() {
      assert.fail();
    },
    async release() {
      phase = 'ready';
    },
    async recover() {
      phase = 'recovery';
    },
  };

  await assert.rejects(
    rotate(config, store, 'account', async () => new Response(null, { status: 503 })),
    error => error.status === 503,
  );
  assert.equal(phase, 'ready');
});
test('HTTP start requires authorized session and callback completes safely', async () => {
  const { oauthHandler } = await import('./handler.ts');
  let identity = null;
  const handle = oauthHandler(config, async () => identity, {
    start: async () => 'https://auth.example.test/',
    callback: async () => 'connected',
    status: async () => true,
  });
  const start = () =>
    handle(
      new Request('https://example.test/start', {
        method: 'POST',
        body: JSON.stringify({ org: 'org', account: 'id' }),
      }),
    );
  assert.equal((await start()).status, 403);
  identity = { session: 'session', actor: 'actor' };
  assert.deepEqual(await (await start()).json(), { url: 'https://auth.example.test/' });
  assert.equal((await handle(new Request(config.redirect + '?code=abc&state=xyz'))).status, 200);
});

test('callback binds static redirect query and rejects ambiguous state', async () => {
  const { oauthHandler } = await import('./handler.ts');
  const redirect = config.redirect + '?region=br';
  const handle = oauthHandler({ redirect }, async () => null, { callback: async () => 'connected' });
  for (const url of [config.redirect + '?state=s&code=c', redirect + '&state=s&state=t&code=c']) {
    assert.equal((await handle(new Request(url))).status, 400);
  }
  assert.equal((await handle(new Request(redirect + '&state=s&code=c'))).status, 200);
});

test('callback accepts the public Supabase origin forwarded by the edge proxy', async () => {
  const { oauthHandler } = await import('./handler.ts');
  const handle = oauthHandler(config, async () => null, { callback: async () => 'connected' });
  const response = await handle(new Request(
    'http://edge-runtime.internal/callback?code=abc&state=xyz',
    { headers: {
      'x-forwarded-host': 'example.test',
      'x-forwarded-proto': 'https',
    } },
  ));
  assert.equal(response.status, 200);
});

test('callback accepts the internal host supplied by the edge proxy', async () => {
  const { oauthHandler } = await import('./handler.ts');
  const handle = oauthHandler(config, async () => null, { callback: async () => 'connected' });
  const response = await handle(new Request(
    'http://edge-runtime.internal/functions/v1/mercado-livre-oauth?code=abc&state=xyz',
    { headers: { host: 'edge-runtime.internal', 'x-forwarded-proto': 'https' } },
  ));
  assert.equal(response.status, 200);
});

test('successful callback shows a clean completion message without markup', async () => {
  const { oauthHandler } = await import('./handler.ts');
  const handle = oauthHandler(config, async () => null, { callback: async () => 'connected' });
  const response = await handle(new Request(config.redirect + '?code=abc&state=xyz'));
  assert.match(response.headers.get('content-type') ?? '', /^text\/plain/);
  const body = await response.text();
  assert.match(body, /Conta conectada com sucesso/);
  assert.doesNotMatch(body, /<[^>]+>/);
});

test('disconnect revokes the Mercado Livre application and removes local credentials', async () => {
  const { oauth } = await import('./index.ts');
  let removed = 0, method = '';
  const service = oauth(config, {
    start: async () => {}, consume: async () => null, connect: async () => {}, redeem: async () => false,
    disconnect: async () => { removed++; return { seller: '12', accessToken: 'secret-token' }; },
  }, async (url, init) => {
    method = init.method;
    assert.equal(new URL(url).pathname, '/users/12/applications/app');
    assert.equal(init.headers.Authorization, 'Bearer secret-token');
    return new Response(null, { status: 204 });
  });
  assert.deepEqual(await service.disconnect('org', 'account'), { disconnected: true, providerRevoked: true });
  assert.equal(method, 'DELETE');
  assert.equal(removed, 1);
});

test('OAuth preflight succeeds without loading provider credentials', async () => {
  const { oauthHandler } = await import('./handler.ts');
  const handle = oauthHandler(null, async () => { throw Error('must not authenticate'); }, null);
  const response = await handle(new Request('https://example.test/oauth', { method: 'OPTIONS' }));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
});
