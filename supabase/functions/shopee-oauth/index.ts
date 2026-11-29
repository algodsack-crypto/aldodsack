export type ShopeeContract = {
  verifiedAt?: string;
  host?: string;
  partnerId?: string;
  redirect?: string;
  scopes?: string[];
  contractVersion?: string;
  country?: string;
};

export type ShopeeGrant = {
  accessToken: string;
  refreshToken: string;
  shopId: number;
  expiresAt: string;
};

export function assertVerified(contract: ShopeeContract) {
  const verified = contract.verifiedAt && !Number.isNaN(Date.parse(contract.verifiedAt));
  if (!verified || !contract.host || !contract.partnerId || !/^\d+$/.test(contract.partnerId) ||
    !contract.redirect || !contract.scopes?.length || contract.contractVersion !== 'v2' ||
    !contract.country || !/^[A-Z]{2}$/.test(contract.country)) throw Error('shopee_contract_unverified');
  const host = new URL(contract.host), redirect = new URL(contract.redirect);
  if (host.protocol !== 'https:' || redirect.protocol !== 'https:' || host.username || host.password ||
    redirect.username || redirect.password || redirect.hash) throw Error('shopee_contract_unverified');
}

export async function hmacHex(secret: string, value: string) {
  if (!secret) throw Error('credentials_unavailable');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value)));
  return Array.from(signature, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function authorization(
  contract: ShopeeContract,
  partnerKey: string,
  timestamp = Math.floor(Date.now() / 1000),
  randomState = () => crypto.randomUUID(),
) {
  assertVerified(contract);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) throw Error('invalid_timestamp');
  const path = '/api/v2/shop/auth_partner', state = randomState();
  if (!state) throw Error('invalid_state');
  const redirect = new URL(contract.redirect!);
  redirect.searchParams.set('state', state);
  const url = new URL(path, contract.host);
  url.search = new URLSearchParams({ partner_id: contract.partnerId!, timestamp: String(timestamp),
    sign: await hmacHex(partnerKey, contract.partnerId + path + timestamp), redirect: redirect.href }).toString();
  return { state, url: url.href };
}

type GrantStore = { save(grant: ShopeeGrant): Promise<void>; remove(): Promise<void> };

export function tokenLifecycle(contract: ShopeeContract, partnerKey: string, store: GrantStore, http: typeof fetch) {
  assertVerified(contract);
  async function token(fields: Record<string, unknown>, expectedShopId: number, timestamp: number) {
    if (!Number.isSafeInteger(expectedShopId) || expectedShopId <= 0) throw Error('invalid_shop');
    const path = '/api/v2/auth/access_token/get';
    const url = new URL(path, contract.host);
    url.search = new URLSearchParams({ partner_id: contract.partnerId!, timestamp: String(timestamp),
      sign: await hmacHex(partnerKey, contract.partnerId + path + timestamp) }).toString();
    const response = await http(url, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ partner_id: Number(contract.partnerId), shop_id: expectedShopId, ...fields }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error || typeof data.access_token !== 'string' || !data.access_token ||
      typeof data.refresh_token !== 'string' || !data.refresh_token || !Number.isSafeInteger(data.expire_in) ||
      data.expire_in <= 0) throw Error(response.status === 401 || response.status === 403 ? 'reauthorization_required' : 'provider_error');
    const shopIds = Array.isArray(data.shop_id_list) ? data.shop_id_list.map(Number) : [Number(data.shop_id ?? expectedShopId)];
    if (!shopIds.includes(expectedShopId)) throw Error('ownership');
    const grant: ShopeeGrant = { accessToken: data.access_token, refreshToken: data.refresh_token, shopId: expectedShopId,
      expiresAt: new Date((timestamp + data.expire_in) * 1000).toISOString() };
    await store.save(grant);
    return grant;
  }
  return {
    exchange: (code: string, shopId: number, timestamp = Math.floor(Date.now() / 1000)) => {
      if (!code) throw Error('invalid_code');
      return token({ code }, shopId, timestamp);
    },
    refresh: (grant: ShopeeGrant, timestamp = Math.floor(Date.now() / 1000)) => {
      if (!grant.refreshToken || grant.shopId <= 0) throw Error('credentials_unavailable');
      return token({ refresh_token: grant.refreshToken }, grant.shopId, timestamp);
    },
    disconnect: () => store.remove(),
  };
}

if(import.meta.main)void import('./runtime.ts').then(module=>module.serveShopeeOAuth());
