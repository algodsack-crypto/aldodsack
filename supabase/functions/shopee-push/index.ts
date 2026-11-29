import { json } from '../_shared/integrations/helpers.ts';
import { assertVerified, type ShopeeContract } from '../shopee-oauth/index.ts';

const MAX_BODY = 256 * 1024;
const MAX_CLOCK_SKEW = 300;

export function receiver(
  contract: ShopeeContract,
  verify: (request: Request, raw: string) => Promise<boolean>,
  record: (raw: string, eventId: string) => Promise<boolean>,
  now = () => Math.floor(Date.now() / 1000),
) {
  return async (request: Request) => {
    try {
      assertVerified(contract);
      if (request.method !== 'POST') return json({}, 405);
      const length = Number(request.headers.get('content-length') ?? 0);
      if (Number.isFinite(length) && length > MAX_BODY) return json({}, 413);
      const raw = await request.text();
      if (!raw || new TextEncoder().encode(raw).byteLength > MAX_BODY) return json({}, raw ? 413 : 400);
      const eventId = request.headers.get('x-shopee-event-id') ?? '';
      const timestamp = Number(request.headers.get('x-shopee-timestamp'));
      if (!/^[A-Za-z0-9._:-]{1,128}$/.test(eventId) || !Number.isSafeInteger(timestamp) ||
        Math.abs(now() - timestamp) > MAX_CLOCK_SKEW || !(await verify(request, raw))) return json({}, 403);
      const payload = JSON.parse(raw);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return json({}, 400);
      if (!await record(raw, eventId)) return json({}, 409);
      return json({}, 200);
    } catch (error) {
      if (error instanceof SyntaxError) return json({}, 400);
      return json({}, (error as Error).message === 'shopee_contract_unverified' ? 503 : 503);
    }
  };
}
if(import.meta.main)void import('./runtime.ts').then(module=>module.serveShopeePush());
