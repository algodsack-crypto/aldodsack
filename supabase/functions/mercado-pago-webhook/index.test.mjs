import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

const secret = 'official-format-webhook-secret';
const now = 1_781_009_491_000;
const paymentId = '123456789';
const requestId = '4ed4fa2b-0b31-42ec-a62f-ad793c486c59';

function signature(ts = String(now / 1000), id = paymentId, request = requestId) {
  const manifest = `id:${id};request-id:${request};ts:${ts};`;
  return `ts=${ts},v1=${createHmac('sha256', secret).update(manifest).digest('hex')}`;
}

function body(overrides = {}) {
  return {
    action: 'payment.updated', api_version: 'v1', data: { id: paymentId },
    date_created: '2026-06-12T13:14:01.351Z', id: 100000000000,
    live_mode: true, type: 'payment', user_id: 987654321, ...overrides,
  };
}

async function setup() {
  const { receiver } = await import('./index.ts');
  const saved = new Map();
  const receive = receiver({ secret, now: () => now, maxBytes: 64 * 1024 }, async (event) => {
    if (saved.has(event.eventKey)) return false;
    saved.set(event.eventKey, event);
    return true;
  });
  return { receive, saved };
}

function request(payload = body(), options = {}) {
  const url = options.url ?? `https://example.test/webhook?data.id=${paymentId}&type=payment`;
  const raw = options.raw ?? JSON.stringify(payload);
  return new Request(url, {
    method: 'POST', body: raw,
    headers: {
      'content-type': 'application/json',
      'x-request-id': options.requestId ?? requestId,
      'x-signature': options.signature ?? signature(),
      ...(options.headers ?? {}),
    },
  });
}

test('accepts the official signature format and persists a sanitized inbox event before ack', async () => {
  const { receive, saved } = await setup();
  const response = await receive(request(body({ access_token: 'must-not-persist' })));
  assert.equal(response.status, 200);
  assert.equal(saved.size, 1);
  const [event] = saved.values();
  assert.deepEqual(event.payload, {
    action: 'payment.updated', dataId: paymentId, notificationId: '100000000000', type: 'payment',
  });
  assert.equal(JSON.stringify(event).includes('must-not-persist'), false);
});

test('rejects invalid or expired signatures, ambiguous ids and timestamp abuse', async () => {
  const { receive } = await setup();
  assert.equal((await receive(request(body(), { signature: 'ts=1781009491,v1=' + '0'.repeat(64) }))).status, 401);
  assert.equal((await receive(request(body(), { signature: signature(String(now / 1000 - 301)) }))).status, 401);
  assert.equal((await receive(request(body(), { signature: signature(String(now + 301_000)) }))).status, 401);
  assert.equal((await receive(request(body(), { url: `https://example.test/?data.id=${paymentId}&data.id=2&type=payment` }))).status, 400);
  assert.equal((await receive(request(body({ data: { id: '2' } })))).status, 400);
});

test('acks exact replay once, rejects malformed/oversized payloads and never persists first', async () => {
  const { receive, saved } = await setup();
  assert.equal((await receive(request())).status, 200);
  assert.equal((await receive(request())).status, 200);
  assert.equal(saved.size, 1);
  assert.equal((await receive(request(null, { raw: '{' }))).status, 400);
  assert.equal((await receive(request(null, {
    raw: JSON.stringify({ ...body(), padding: 'x'.repeat(70_000) }),
  }))).status, 413);
  assert.equal(saved.size, 1);
});
