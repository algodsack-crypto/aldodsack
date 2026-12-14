import test from 'node:test';
import assert from 'node:assert/strict';
test('allowlist, duplicate event key, persistence failure before acknowledgement', async () => {
  const { receiver } = await import('./index.ts');
  const keys = new Set();
  let fail = false;
  const receive = receiver(async (seller, application, key) => {
    assert.equal(seller, '7');
    assert.equal(application, '17');
    if (fail) throw Error();
    keys.add(key);
    return true;
  });
  const call = (resource) =>
    receive(
      new Request('https://example.test', {
        method: 'POST',
        body: JSON.stringify({ _id: 'uuid', user_id: 7, application_id: 17, topic: 'orders_v2', resource }),
      }),
    );
  assert.equal((await call('/orders/1')).status, 200);
  assert.equal((await call('/orders/1')).status, 200);
  assert.equal(keys.size, 1);
  assert.equal((await call('/orders/../users/me')).status, 400);
  assert.equal((await call('/orders/1/users/me')).status, 400);
  fail = true;
  assert.equal((await call('/orders/1')).status, 503);
});
test('seller and app must be scalar identifiers', async () => {
  const { receiver } = await import('./index.ts');
  const receive = receiver(async () => true);
  for (const override of [{ application_id: [17] }, { user_id: [7] }]) {
    const event = {
      application_id: 17,
      user_id: 7,
      _id: 'id',
      topic: 'items',
      resource: '/items/MLB1',
      ...override,
    };
    assert.equal(
      (await receive(new Request('https://example.test', { method: 'POST', body: JSON.stringify(event) })))
        .status,
      400,
    );
  }
});

test('stored provider application authorizes webhook without a global client id', async () => {
  const { recordConfiguredEvent } = await import('./index.ts');
  const calls = [];
  const db = async (parts, ...values) => {
    const statement = parts.join('?');
    calls.push([statement, values]);
    if (statement.includes('from ml_private.accounts')) return [{ org: 'org-1' }];
    if (statement.includes('from public.integration_provider_configurations')) return [{
      decrypted_secret: JSON.stringify({
        clientId: '17', clientSecret: 'secret-value', redirect: 'https://example.test/callback', encryptionKey: 'key',
      }),
    }];
    if (statement.includes('ml_private.record_event')) return [{ recorded: true }];
    throw Error('unexpected_query');
  };
  assert.equal(await recordConfiguredEvent(db, '7', '17', 'event-1'), true);
  assert.equal(calls.length, 3);
  assert.equal(await recordConfiguredEvent(db, '7', '18', 'event-2'), false);
  assert.equal(calls.length, 5);
});

test('webhook rejects an application not configured for the seller', async () => {
  const { receiver } = await import('./index.ts');
  const receive = receiver(async () => false);
  const response = await receive(new Request('https://example.test', {
    method: 'POST',
    body: JSON.stringify({ _id: 'uuid', user_id: 7, application_id: 18, topic: 'orders_v2', resource: '/orders/1' }),
  }));
  assert.equal(response.status, 400);
});
