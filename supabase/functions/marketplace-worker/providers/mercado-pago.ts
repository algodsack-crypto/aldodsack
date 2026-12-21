import { providerError } from '../../_shared/integrations/helpers.ts';

type Account = { seller: string; token: string };
type OAuthConfig = { clientId: string; clientSecret: string };
type Grant = {
  access_token: string; refresh_token?: string; expires_in: number; user_id: number;
  grant_type?: 'client_credentials';
};

export type MercadoPagoEvent = {
  event_id: string;
  version: number;
  occurred_at: string;
  external_reference: string;
  marketplace_channel: 'ML' | 'Shopee';
  marketplace_account_id: string;
  provider: 'mercado_pago';
  external_payment_id: string;
  status: 'pending' | 'authorized' | 'captured' | 'cancelled' | 'failed' | 'partially_refunded' | 'refunded';
  amount_minor: number;
  currency: string;
  refund?: { external_refund_id: string; amount_minor: number };
};

export async function ingestMercadoPagoEvents(
  events: MercadoPagoEvent[],
  scope: { organizationId: string },
  resolveOrder: (
    externalReference: string,marketplaceChannel: string,marketplaceAccountId: string,
  ) => Promise<Array<{ channel: string; external_order_id: string }>>,
  record: (payload: MercadoPagoEvent & {
    organization_id: string; channel: string; external_order_id: string;
  }) => Promise<void>,
) {
  if (!events.length) throw Error('invalid_payment');
  const { external_reference: reference,marketplace_channel: channel,
    marketplace_account_id: account } = events[0];
  if (events.some(event => event.external_reference !== reference || event.marketplace_channel !== channel ||
    event.marketplace_account_id !== account)) throw Error('ambiguous_order_link');
  const orders = await resolveOrder(reference,channel,account);
  if (!orders.length) throw Error('order_not_linked');
  if (orders.length !== 1 || orders[0].channel !== channel || !orders[0].external_order_id) {
    throw Error('ambiguous_order_link');
  }
  for (const event of events) await record({ ...event, organization_id: scope.organizationId,
    channel: orders[0].channel, external_order_id: orders[0].external_order_id });
}

export function toMinor(value: unknown) {
  const source = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof source !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/.test(source)) throw Error('invalid_amount');
  const [whole, fraction = ''] = source.split('.');
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(minor)) throw Error('invalid_amount');
  return minor;
}

function grant(value: unknown, refreshRequired = true): Grant {
  const candidate = value as Partial<Grant>;
  if (!candidate || typeof candidate.access_token !== 'string' || !candidate.access_token ||
    (refreshRequired && (typeof candidate.refresh_token !== 'string' || !candidate.refresh_token)) ||
    !Number.isSafeInteger(candidate.expires_in) || Number(candidate.expires_in) <= 0 ||
    !Number.isSafeInteger(candidate.user_id) || Number(candidate.user_id) <= 0) throw Error('provider_error');
  return candidate as Grant;
}

export async function createMercadoPagoClientToken(config: OAuthConfig, http: typeof fetch) {
  try {
    const response = await http('https://api.mercadopago.com/oauth/token', {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: config.clientId, client_secret: config.clientSecret,
        grant_type: 'client_credentials' }),
    });
    if (response.ok) return { ...grant(await response.json(), false), grant_type: 'client_credentials' as const };
  } catch { /* Provider diagnostics and request data can contain credentials. */ }
  throw Error('provider_error');
}

export async function refreshMercadoPagoToken(config: OAuthConfig, refreshToken: string, http: typeof fetch) {
  try {
    const response = await http('https://api.mercadopago.com/oauth/token', {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: config.clientId, client_secret: config.clientSecret,
        grant_type: 'refresh_token', refresh_token: refreshToken }),
    });
    if (response.ok) return grant(await response.json());
  } catch { /* Provider diagnostics and request data can contain credentials. */ }
  throw Error('provider_error');
}

function iso(value: unknown) {
  if (typeof value !== 'string' || !value || !Number.isFinite(Date.parse(value))) throw Error('invalid_payment');
  return new Date(value).toISOString();
}

function version(date: string, ordinal: number) {
  const value = Date.parse(date) * 100 + ordinal;
  if (!Number.isSafeInteger(value) || value <= 0) throw Error('invalid_payment');
  return value;
}

export function mercadoPagoProvider(account: Account, http: typeof fetch) {
  async function request(path: string) {
    const response = await http('https://api.mercadopago.com' + path, {
      method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer ' + account.token },
    });
    if (!response.ok) throw Object.assign(Error(providerError(response.status).code), { status: response.status });
    return response.json();
  }
  return {
    async fetchPayment(id: string): Promise<MercadoPagoEvent[]> {
      if (!/^[1-9]\d{0,31}$/.test(id)) throw Error('invalid_payment');
      const payment = await request('/v1/payments/' + id);
      if (String(payment.id) !== id || String(payment.collector_id) !== account.seller) throw Error('ownership');
      const metadata = payment.metadata as Record<string,unknown> | null;
      if (typeof payment.external_reference !== 'string' || !/^[\w.:/-]{1,128}$/.test(payment.external_reference) ||
        typeof payment.currency_id !== 'string' || !/^[A-Z]{3}$/.test(payment.currency_id)) throw Error('invalid_payment');
      if (!metadata || !['ML','Shopee'].includes(String(metadata.channel)) ||
        typeof metadata.marketplace_account_id !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(metadata.marketplace_account_id)) {
        throw Error('invalid_order_link');
      }
      const amount = toMinor(payment.transaction_amount);
      const created = iso(payment.date_created), updated = iso(payment.date_last_updated);
      const statuses: Record<string, MercadoPagoEvent['status']> = {
        pending: 'pending', in_process: 'pending', in_mediation: 'pending', authorized: 'authorized',
        approved: 'captured', cancelled: 'cancelled', rejected: 'failed', refunded: 'captured', charged_back: 'captured',
      };
      const target = statuses[payment.status];
      if (!target) throw Error('unsupported_status');
      const base = {
        external_reference: payment.external_reference,marketplace_channel: metadata.channel as 'ML'|'Shopee',
        marketplace_account_id: metadata.marketplace_account_id,provider: 'mercado_pago' as const,
        external_payment_id: id, amount_minor: amount, currency: payment.currency_id,
      };
      const events: MercadoPagoEvent[] = [{ ...base, event_id: `mp:${id}:pending`, version: version(created, 0),
        occurred_at: created, status: 'pending' }];
      const targetTime = target === 'captured' && payment.date_approved ? iso(payment.date_approved) : updated;
      if (target !== 'pending') events.push({ ...base, event_id: `mp:${id}:${target}`, version: version(targetTime, 1),
        occurred_at: targetTime, status: target });
      const rawRefunds = await request('/v1/payments/' + id + '/refunds');
      if (!Array.isArray(rawRefunds) || rawRefunds.length > 100) throw Error('invalid_refunds');
      const refunds = rawRefunds.map(refund => ({
        id: String(refund.id), amount: toMinor(refund.amount), occurred: iso(refund.date_created),
      })).sort((left, right) => left.occurred.localeCompare(right.occurred) || left.id.localeCompare(right.id));
      let refunded = 0;
      for (const [index, refund] of refunds.entries()) {
        if (!/^[1-9]\d{0,31}$/.test(refund.id) || refunded + refund.amount > amount) throw Error('invalid_refunds');
        refunded += refund.amount;
        events.push({ ...base, event_id: `mp:refund:${refund.id}`, version: version(refund.occurred, index + 2),
          occurred_at: refund.occurred, status: refunded === amount ? 'refunded' : 'partially_refunded',
          refund: { external_refund_id: refund.id, amount_minor: refund.amount } });
      }
      if (payment.status === 'charged_back' && refunded !== amount) {
        throw Object.assign(Error('payment_review_required'), { review: {
          external_payment_id: id,external_reference: payment.external_reference,
          marketplace_channel: metadata.channel,marketplace_account_id: metadata.marketplace_account_id,
          reason: 'charged_back_without_refund',
        } });
      }
      if (payment.status === 'refunded' && refunded !== amount) throw Error('invalid_refunds');
      return events;
    },
  };
}
