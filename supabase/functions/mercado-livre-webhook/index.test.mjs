import test from 'node:test';
import assert from 'node:assert/strict';
test('allowlist, duplicate event key, persistence failure before acknowledgement', async () => {
  const { receiver } = await import('./index.ts');
  const keys = new Set();
  let fail = false;
  const receive = receiver('17', async (seller, key) => {
    assert.equal(seller, '7');
    if (fail) throw Error();
    keys.add(key);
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
  const receive = receiver('17', async () => {});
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
