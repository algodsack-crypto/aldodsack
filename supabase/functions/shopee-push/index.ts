import { json } from '../_shared/integrations/helpers.ts';
import { assertVerified, type ShopeeContract } from '../shopee-oauth/index.ts';

export function receiver(
  contract: ShopeeContract,
  verify: (request: Request, raw: string) => Promise<boolean>,
  record: (raw: string) => Promise<void>,
) {
  return async (request: Request) => {
    try {
      assertVerified(contract);
      if (request.method !== 'POST') return json({}, 405);
      const raw = await request.text();
      if (!raw || !(await verify(request, raw))) return json({}, 403);
      await record(raw);
      return json({}, 200);
    } catch (error) {
      return json({}, (error as Error).message === 'shopee_contract_unverified' ? 503 : 503);
    }
  };
}
