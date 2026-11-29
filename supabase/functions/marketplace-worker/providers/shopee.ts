import { assertVerified, type ShopeeContract } from '../../shopee-oauth/index.ts';

type Capability = { stock: boolean; price: boolean };

export function provider(
  contract: ShopeeContract,
  capability: Capability,
  mutation: (kind: 'stock' | 'price', payload: unknown) => Promise<void>,
) {
  const write = async (kind: 'stock' | 'price', payload: unknown) => {
    assertVerified(contract);
    if (capability[kind] !== true) throw Error('writes_disabled');
    await mutation(kind, payload);
  };
  return {
    stock: (payload: unknown) => write('stock', payload),
    price: (payload: unknown) => write('price', payload),
  };
}
