import { json } from '../_shared/integrations/helpers.ts';

function identifier(value: unknown) {
  return typeof value === 'number'
    ? Number.isSafeInteger(value) && value > 0
    : typeof value === 'string' && /^[1-9]\d*$/.test(value);
}
export function receiver(app: string, record: (seller: string, key: string) => Promise<void>) {
  return async (request: Request) => {
    if (request.method !== 'POST') return json({}, 405);
    const event = await request.json().catch(() => null);
    if (
      !event || !identifier(event.application_id) || String(event.application_id) !== app ||
      !identifier(event.user_id) ||
      typeof event._id !== 'string' || !/^[\w-]{1,128}$/.test(event._id) || typeof event.resource !== 'string'
    ) return json({}, 400);
    const allowed = event.topic === 'orders_v2'
      ? /^\/orders\/[1-9]\d*$/
      : event.topic === 'items'
      ? /^\/items\/MLB\d+$/
      : null;
    if (!allowed?.test(event.resource)) return json({}, 400);
    try {
      await record(String(event.user_id), JSON.stringify([event.topic, event.resource, event._id]));
      return json({}, 200);
    } catch {
      return json({}, 503);
    }
  };
}
if (import.meta.main) {
  const { database, required } = await import('../_shared/integrations/ml-server.ts');
  const db = database();
  Deno.serve(receiver(required('ML_CLIENT_ID'), async (seller, key) => {
    await db`select ml_private.record_event(${seller},${key})`;
  }));
}
