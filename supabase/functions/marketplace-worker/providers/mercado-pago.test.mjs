import test from 'node:test';
import assert from 'node:assert/strict';

const payment = {
  id: 123456789, collector_id: 987654321, status: 'approved',
  transaction_amount: 24.50, currency_id: 'BRL', external_reference: 'ORDER-42',
  metadata: { channel: 'ML', marketplace_account_id: '11111111-1111-4111-8111-111111111111' },
  date_created: '2026-11-29T12:00:00.000Z', date_approved: '2026-11-29T12:01:00.000Z',
  date_last_updated: '2026-11-29T12:01:00.000Z',
};

test('fetches an owned payment and normalizes pending/capture with exact minor units', async () => {
  const { mercadoPagoProvider } = await import('./mercado-pago.ts');
  const calls = [];
  const api = mercadoPagoProvider({ seller: '987654321', token: 'secret' }, async (url, init) => {
    calls.push({ url, authorization: init.headers.Authorization });
    if (url.endsWith('/refunds')) return Response.json([]);
    return Response.json(payment);
  });
  const events = await api.fetchPayment('123456789');
  assert.deepEqual(events.map(event => [event.status, event.amount_minor]), [['pending', 2450], ['captured', 2450]]);
  assert.equal(events[0].external_reference, 'ORDER-42');
  assert.equal(events[0].marketplace_channel, 'ML');
  assert.equal(events[0].marketplace_account_id, '11111111-1111-4111-8111-111111111111');
  assert.equal(calls.every(call => call.authorization === 'Bearer secret'), true);
  assert.equal(JSON.stringify(events).includes('secret'), false);
});

test('orders refunds deterministically and never emits stock restoration', async () => {
  const { mercadoPagoProvider } = await import('./mercado-pago.ts');
  const refunds = [
    { id: 22, amount: 14.50, date_created: '2026-11-29T12:03:00.000Z' },
    { id: 11, amount: 10, date_created: '2026-11-29T12:02:00.000Z' },
  ];
  const api = mercadoPagoProvider({ seller: '987654321', token: 'secret' }, async (url) =>
    Response.json(url.endsWith('/refunds') ? refunds : { ...payment, status: 'refunded' }));
  const events = await api.fetchPayment('123456789');
  assert.deepEqual(events.slice(2).map(event => [event.status, event.refund.external_refund_id]), [
    ['partially_refunded', '11'], ['refunded', '22'],
  ]);
  assert.equal(events.some(event => 'restore_stock' in event), false);
});

test('rejects tenant ownership mismatch, malformed ids and unsafe rounding', async () => {
  const { mercadoPagoProvider, toMinor } = await import('./mercado-pago.ts');
  const api = mercadoPagoProvider({ seller: '1', token: 'secret' }, async () => Response.json(payment));
  await assert.rejects(api.fetchPayment('123456789'), /ownership/);
  await assert.rejects(api.fetchPayment('../users/me'), /invalid_payment/);
  assert.equal(toMinor('10.01'), 1001);
  assert.throws(() => toMinor('10.001'), /invalid_amount/);
  assert.throws(() => toMinor(Number.MAX_SAFE_INTEGER), /invalid_amount/);
  const inconsistent = mercadoPagoProvider({ seller: '987654321', token: 'secret' }, async url =>
    Response.json(url.endsWith('/refunds') ? [] : { ...payment, status: 'refunded' }));
  await assert.rejects(inconsistent.fetchPayment('123456789'), /invalid_refunds/);
  const unscoped = mercadoPagoProvider({ seller: '987654321', token: 'secret' }, async url =>
    Response.json(url.endsWith('/refunds') ? [] : { ...payment, metadata: {} }));
  await assert.rejects(unscoped.fetchPayment('123456789'), /invalid_order_link/);
});

test('charged back without provider refunds is retained for review and never normalized as captured', async () => {
  const { mercadoPagoProvider } = await import('./mercado-pago.ts');
  const api = mercadoPagoProvider({ seller: '987654321', token: 'secret' }, async url =>
    Response.json(url.endsWith('/refunds') ? [] : { ...payment, status: 'charged_back' }));
  await assert.rejects(api.fetchPayment('123456789'), error => {
    assert.equal(error.message, 'payment_review_required');
    assert.deepEqual(error.review, {
      external_payment_id: '123456789', external_reference: 'ORDER-42', marketplace_channel: 'ML',
      marketplace_account_id: '11111111-1111-4111-8111-111111111111', reason: 'charged_back_without_refund',
    });
    return true;
  });
});

test('refresh uses the official grant and exposes no credentials in errors', async () => {
  const { refreshMercadoPagoToken } = await import('./mercado-pago.ts');
  let body;
  const grant = await refreshMercadoPagoToken({ clientId: 'app', clientSecret: 'private' }, 'refresh', async (_url, init) => {
    body = JSON.parse(init.body);
    return Response.json({ access_token: 'A', refresh_token: 'R', expires_in: 3600, user_id: 987654321 });
  });
  assert.deepEqual(body, { client_id: 'app', client_secret: 'private', grant_type: 'refresh_token', refresh_token: 'refresh' });
  assert.equal(grant.user_id, 987654321);
  await assert.rejects(refreshMercadoPagoToken({ clientId: 'app', clientSecret: 'private' }, 'refresh', async () =>
    Response.json({ message: 'contains private' }, { status: 401 })), error => error.message === 'provider_error');
});

test('renews an own-account token with client credentials', async () => {
  const { createMercadoPagoClientToken } = await import('./mercado-pago.ts');
  let body;
  const grant = await createMercadoPagoClientToken({ clientId: 'app', clientSecret: 'private' }, async (_url, init) => {
    body = JSON.parse(init.body);
    return Response.json({ access_token: 'OWNER', expires_in: 21600, user_id: 987654321 });
  });
  assert.deepEqual(body, { client_id: 'app', client_secret: 'private', grant_type: 'client_credentials' });
  assert.deepEqual(grant, {
    access_token: 'OWNER', expires_in: 21600, user_id: 987654321, grant_type: 'client_credentials',
  });
});

test('persists normalized payment/refunds through Task 4 RPC payloads with an exact order match', async () => {
  const { ingestMercadoPagoEvents } = await import('./mercado-pago.ts');
  const api = (await import('./mercado-pago.ts')).mercadoPagoProvider(
    { seller: '987654321', token: 'secret' },
    async url => Response.json(url.endsWith('/refunds') ? [] : payment),
  );
  const events = await api.fetchPayment('123456789');
  const recorded = [];
  await ingestMercadoPagoEvents(events, { organizationId: 'org' }, async (external, channel, account) => {
    assert.equal(external, 'ORDER-42');
    assert.equal(channel, 'ML');
    assert.equal(account, '11111111-1111-4111-8111-111111111111');
    return [{ channel: 'ML', external_order_id: 'ORDER-42' }];
  }, async payload => { recorded.push(payload); });
  assert.equal(recorded.length, 2);
  assert.deepEqual(recorded[1], expectSubset({ organization_id: 'org', channel: 'ML', status: 'captured' }));
  await assert.rejects(ingestMercadoPagoEvents(events, { organizationId: 'org' }, async () => [], async () => {}), /order_not_linked/);
  await assert.rejects(ingestMercadoPagoEvents(events, { organizationId: 'org' }, async () => [
    { channel: 'ML', external_order_id: 'ORDER-42' }, { channel: 'ML', external_order_id: 'ORDER-43' },
  ], async () => {}), /ambiguous_order_link/);
});

function expectSubset(expected) {
  return Object.assign({}, expected, {
    event_id: 'mp:123456789:captured', version: Date.parse(payment.date_last_updated) * 100 + 1,
    occurred_at: payment.date_last_updated, external_reference: payment.external_reference,
    marketplace_channel: 'ML', marketplace_account_id: '11111111-1111-4111-8111-111111111111',
    external_order_id: payment.external_reference,
    provider: 'mercado_pago', external_payment_id: '123456789', amount_minor: 2450, currency: 'BRL',
  });
}
