import { json, preflight } from '../_shared/integrations/helpers.ts';
import { loadProviderConfiguration } from '../_shared/integrations/provider-config.ts';

type Config = { clientId: string; clientSecret: string; redirect: string };
export type MercadoPagoTransaction = {
  org: string; account: string; session: string; hash: string; verifier: string; expires: number;
};
export type MercadoPagoGrant = {
  access_token: string; refresh_token?: string; expires_in: number; user_id: number;
  grant_type?: 'client_credentials';
};
type Identity = { actor: string; session: string };
type Store = {
  start(value: MercadoPagoTransaction): Promise<void>;
  consume(hash: string): Promise<MercadoPagoTransaction | null>;
  connect(value: MercadoPagoTransaction, seller: string, grant: MercadoPagoGrant): Promise<void>;
  connectOwn(org: string, account: string, actor: string, seller: string, grant: MercadoPagoGrant): Promise<void>;
  disconnect(org: string, account: string, actor: string): Promise<boolean>;
  status(org: string, account: string): Promise<{ status: string; capabilities: string[] }>;
};

const base64url = (value: Uint8Array) =>
  btoa(String.fromCharCode(...value)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
const digest = async (value: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
const hex = (value: Uint8Array) => Array.from(value, byte => byte.toString(16).padStart(2, '0')).join('');

function parseGrant(value: unknown, refreshRequired = true): MercadoPagoGrant {
  const grant = value as Partial<MercadoPagoGrant>;
  if (!grant || typeof grant.access_token !== 'string' || !grant.access_token ||
    (refreshRequired && (typeof grant.refresh_token !== 'string' || !grant.refresh_token)) ||
    !Number.isSafeInteger(grant.expires_in) || Number(grant.expires_in) <= 0 ||
    !Number.isSafeInteger(grant.user_id) || Number(grant.user_id) <= 0) throw Error('provider_error');
  return grant as MercadoPagoGrant;
}

async function exchange(config: Config, fields: Record<string, string>, http: typeof fetch, refreshRequired = true) {
  try {
    const response = await http('https://api.mercadopago.com/oauth/token', {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: config.clientId, client_secret: config.clientSecret, ...fields }),
    });
    if (response.ok) return parseGrant(await response.json(), refreshRequired);
  } catch { /* Provider diagnostics may contain credentials. */ }
  throw Error('provider_error');
}

export function mercadoPagoOAuth(config: Config, store: Store, http: typeof fetch) {
  const redirect = new URL(config.redirect);
  if (redirect.protocol !== 'https:' || redirect.username || redirect.password || redirect.hash) throw Error('invalid_redirect');
  return {
    async connectOwn(org: string, account: string, actor: string) {
      const grant = { ...await exchange(config, { grant_type: 'client_credentials' }, http, false),
        grant_type: 'client_credentials' as const };
      const response = await http('https://api.mercadopago.com/users/me', {
        redirect: 'error', headers: { Authorization: 'Bearer ' + grant.access_token },
      });
      if (!response.ok) throw Error('provider_error');
      const profile = await response.json();
      if (!Number.isSafeInteger(profile.id) || String(profile.id) !== String(grant.user_id)) throw Error('ownership');
      await store.connectOwn(org, account, actor, String(profile.id), grant);
      return 'connected';
    },
    async start(org: string, account: string, session: string) {
      const state = random(), verifier = random();
      await store.start({ org, account, session, verifier, hash: hex(await digest(state)), expires: Date.now() + 600_000 });
      const url = new URL('https://auth.mercadopago.com/authorization');
      url.search = new URLSearchParams({ response_type: 'code', client_id: config.clientId,
        redirect_uri: config.redirect, platform_id: 'mp', state, code_challenge_method: 'S256',
        code_challenge: base64url(await digest(verifier)) }).toString();
      return url.href;
    },
    async callback(state: string, code: string) {
      if (!state || !code) throw Error('invalid_callback');
      const transaction = await store.consume(hex(await digest(state)));
      if (!transaction || transaction.expires <= Date.now()) throw Error('invalid_state');
      const grant = await exchange(config, { grant_type: 'authorization_code', code,
        redirect_uri: config.redirect, code_verifier: transaction.verifier }, http);
      const response = await http('https://api.mercadopago.com/users/me', {
        redirect: 'error', headers: { Authorization: 'Bearer ' + grant.access_token },
      });
      if (!response.ok) throw Error('provider_error');
      const profile = await response.json();
      if (!Number.isSafeInteger(profile.id) || String(profile.id) !== String(grant.user_id)) throw Error('ownership');
      await store.connect(transaction, String(profile.id), grant);
      return 'connected';
    },
    disconnect: (org: string, account: string, actor: string) => store.disconnect(org, account, actor),
    status: (org: string, account: string) => store.status(org, account),
  };
}

export function mercadoPagoHandler(
  config: Config | null,
  authenticate: (request: Request, org: string, account: string) => Promise<Identity | null>,
  service: ReturnType<typeof mercadoPagoOAuth> | null,
) {
  return async (request: Request) => {
    const options = preflight(request);
    if (options) return options;
    try {
      const url = new URL(request.url);
      if (request.method === 'GET') {
        if (!config || !service) return json({ erro: 'Integração não configurada.' }, 503);
        const callback = new URL(config.redirect);
        if (url.origin !== callback.origin || url.pathname !== callback.pathname ||
          url.searchParams.getAll('state').length !== 1 || url.searchParams.getAll('code').length !== 1) return json({}, 400);
        const fixed = new URLSearchParams(url.searchParams); fixed.delete('state'); fixed.delete('code');
        if (fixed.toString() !== callback.searchParams.toString()) return json({}, 400);
        return json({ status: await service.callback(url.searchParams.get('state') ?? '', url.searchParams.get('code') ?? '') });
      }
      if (request.method !== 'POST') return json({}, 405);
      const input = await request.json();
      const identity = await authenticate(request, input.org, input.account);
      if (!identity) return json({}, 403);
      if (input.action === 'status' && (!config || !service)) return json({ status: 'unconfigured', capabilities: [],
        guidance: 'Configure as credenciais do Mercado Pago no servidor.' });
      if (!config || !service) return json({ erro: 'Integração não configurada.' }, 503);
      if (input.action === 'status') return json(await service.status(input.org, input.account));
      if (input.action === 'disconnect') return json({ disconnected: await service.disconnect(input.org, input.account, identity.actor) });
      if (input.action === 'start_oauth') return json({ url: await service.start(input.org, input.account, identity.session) });
      if (input.action && input.action !== 'start') return json({}, 400);
      await service.connectOwn(input.org, input.account, identity.actor);
      return json({ connected: true });
    } catch { return json({ erro: 'Não foi possível concluir a conexão.' }, 400); }
  };
}

function optionalConfig(): Config | null {
  const clientId = Deno.env.get('MP_CLIENT_ID'), clientSecret = Deno.env.get('MP_CLIENT_SECRET'), redirect = Deno.env.get('MP_REDIRECT_URI');
  return clientId && clientSecret && redirect ? { clientId, clientSecret, redirect } : null;
}

if (import.meta.main) {
  const { database, encryption, required } = await import('../_shared/integrations/ml-server.ts');
  const { mercadoPagoStore } = await import('./store.ts');
  Deno.serve(async request => {
    const options=preflight(request);if(options)return options;
    const db=database();try{
      let org='';if(request.method==='POST')try{org=String((await request.clone().json()).org??'')}catch{/* validated by handler */}
      else{const state=new URL(request.url).searchParams.get('state');if(state){const hash=hex(await digest(state));
        const[row]=await db`select organization_id from public.integration_oauth where state_hash=${hash}`;if(row)org=String(row.organization_id)}}
      const stored=org?await loadProviderConfiguration(db,org,'MP'):null,environment=optionalConfig(),environmentKey=Deno.env.get('MP_ENCRYPTION_KEY');
      const config=stored?.clientId&&stored.clientSecret?{clientId:stored.clientId,clientSecret:stored.clientSecret,redirect:stored.redirect}:environment;
      const key=stored?.clientId&&stored.clientSecret?stored.encryptionKey:environmentKey;
      const service=config&&key?mercadoPagoOAuth(config,mercadoPagoStore(db,encryption(key)),fetch):null;
      return await mercadoPagoHandler(config&&service?config:null,async(incoming,organization,account)=>{
        const authorization=incoming.headers.get('authorization');if(!authorization?.startsWith('Bearer '))return null;
        const response=await fetch(required('SUPABASE_URL')+'/auth/v1/user',{redirect:'error',
          headers:{Authorization:authorization,apikey:required('SUPABASE_ANON_KEY')}});if(!response.ok)return null;
        const{id:actor}=await response.json();const claims=JSON.parse(atob(authorization.split('.')[1].replaceAll('-','+').replaceAll('_','/')));
        if(!claims.session_id||claims.sub!==actor)return null;const rows=await db`select 1 from public.marketplace_accounts a
          join public.organization_members m using(organization_id) where a.organization_id=${organization} and a.channel='MP'
          and a.id=${account} and m.user_id=${actor} and m.role in('member','owner')`;
        return rows.length?{actor,session:[actor,claims.session_id,organization,account].join('/')}:null;
      },service)(request);
    }finally{await db.end()}
  });
}
