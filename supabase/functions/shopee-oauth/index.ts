export type ShopeeContract = {
  verifiedAt?: string;
  host?: string;
  partnerId?: string;
  redirect?: string;
  scopes?: string[];
};

export function assertVerified(contract: ShopeeContract) {
  const verified = contract.verifiedAt && !Number.isNaN(Date.parse(contract.verifiedAt));
  if (!verified || !contract.host || !contract.partnerId || !contract.redirect || !contract.scopes?.length) {
    throw Error('shopee_contract_unverified');
  }
  const host = new URL(contract.host);
  const redirect = new URL(contract.redirect);
  if (host.protocol !== 'https:' || redirect.protocol !== 'https:') throw Error('shopee_contract_unverified');
}

export function authorization(contract: ShopeeContract, build: (state: string) => string) {
  assertVerified(contract);
  const state = crypto.randomUUID();
  return { state, url: build(state) };
}
