import { providerError } from '../_shared/integrations/helpers.ts';

type Config = { clientId: string; clientSecret: string; redirect: string };
export type Transaction = {
  org: string;
  account: string;
  session: string;
  hash: string;
  verifier: string;
  expires: number;
};
type Grant = { access_token: string; refresh_token: string; expires_in: number; user_id: number };
interface Store {
  start(t: Transaction): Promise<void>;
  consume(hash: string): Promise<Transaction | null>;
  connect(t: Transaction, seller: string, grant: Grant): Promise<void>;
  redeem(session: string): Promise<boolean>;
  disconnect?(org: string, account: string): Promise<{ seller: string; accessToken: string } | null>;
}
const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
async function digest(value: string) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

async function exchange(config: Config, fields: Record<string, string>, http: typeof fetch): Promise<Grant> {
  let response: Response;
  try {
    response = await http('https://api.mercadolibre.com/oauth/token', {
      method: 'POST',
      redirect: 'error',
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        ...fields,
      }),
    });
  } catch { /* Provider diagnostics can contain credentials. */ }
  if (!response!) throw Error('provider_error');
  if (!response.ok) {
    const retryAfter = Number(response.headers.get('retry-after'));
    throw Object.assign(Error(providerError(response.status).code), { status: response.status,
      ...(Number.isFinite(retryAfter) && retryAfter >= 0 ? { retryAfter } : {}) });
  }
  const grant = await response.json().catch(() => null);
  if (
    typeof grant?.access_token === 'string' && grant.access_token &&
    typeof grant.refresh_token === 'string' &&
    grant.refresh_token && Number.isSafeInteger(grant.expires_in) && grant.expires_in > 0
  ) return grant;
  throw Error('provider_error');
}
export function oauth(config: Config, store: Store, http: typeof fetch) {
  const redirect = new URL(config.redirect);
  if (redirect.protocol !== 'https:' || redirect.hash || redirect.username || redirect.password) {
    throw Error('invalid_redirect');
  }
  return {
    async start(org: string, account: string, session: string) {
      const state = random(), verifier = random();
      await store.start({
        org,
        account,
        session,
        verifier,
        hash: hex(await digest(state)),
        expires: Date.now() + 600000,
      });
      const url = new URL('https://auth.mercadolivre.com.br/authorization');
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: config.clientId,
        redirect_uri: config.redirect,
        state,
        code_challenge_method: 'S256',
        code_challenge: base64url(await digest(verifier)),
      }).toString();
      return url.href;
    },
    async callback(state: string, code: string) {
      if (!state || !code) throw Error('invalid_callback');
      const transaction = await store.consume(hex(await digest(state)));
      if (!transaction || transaction.expires <= Date.now()) throw Error('invalid_state');
      const grant = await exchange(config, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: config.redirect,
        code_verifier: transaction.verifier,
      }, http);
      const response = await http('https://api.mercadolibre.com/users/me', {
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + grant.access_token },
      });
      if (!response.ok) throw Error('provider_error');
      const { id } = await response.json();
      if (!Number.isSafeInteger(id) || id <= 0 || id !== grant.user_id) throw Error('ownership');
      await store.connect(transaction, String(id), grant);
      return 'connected';
    },
    status: (session: string) => store.redeem(session),
    async disconnect(org: string, account: string) {
      if (!store.disconnect) throw Error('disconnect_unavailable');
      const credentials = await store.disconnect(org, account);
      if (!credentials) return { disconnected: true, providerRevoked: false };
      let providerRevoked = false;
      try {
        const response = await http('https://api.mercadolibre.com/users/' + encodeURIComponent(credentials.seller) +
          '/applications/' + encodeURIComponent(config.clientId), { method: 'DELETE', redirect: 'error',
          headers: { Authorization: 'Bearer ' + credentials.accessToken } });
        providerRevoked = response.ok || response.status === 404;
      } catch { /* Local disconnect is authoritative; reconnect is required if remote revoke failed. */ }
      return { disconnected: true, providerRevoked };
    },
  };
}
interface Rotation {
  reserve(account: string): Promise<string | null>;
  replace(account: string, grant: Grant): Promise<void>;
  release(account: string): Promise<void>;
  recover(account: string): Promise<void>;
}
export async function rotate(config: Config, store: Rotation, account: string, http: typeof fetch) {
  const refresh = await store.reserve(account);
  if (!refresh) throw Error('rotation_unavailable');
  try {
    await store.replace(
      account,
      await exchange(config, { grant_type: 'refresh_token', refresh_token: refresh }, http),
    );
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number' && providerError(status).retryable) {
      await store.release(account);
      throw error;
    }
    await store.recover(account);
    throw Error('reauthorization_required');
  }
}
if (import.meta.main) void import('./runtime.ts').then((runtime) => runtime.serveOAuth());
