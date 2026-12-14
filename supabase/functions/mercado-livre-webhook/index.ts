import { json } from '../_shared/integrations/helpers.ts';
import type { Database } from '../_shared/integrations/ml-server.ts';
import { loadProviderConfiguration } from '../_shared/integrations/provider-config.ts';

function identifier(value: unknown) {
  return typeof value === 'number'
    ? Number.isSafeInteger(value) && value > 0
    : typeof value === 'string' && /^[1-9]\d*$/.test(value);
}
export async function recordConfiguredEvent(
  db: Database,
  seller: string,
  application: string,
  key: string,
) {
  const [account] = await db`select org from ml_private.accounts where seller=${seller}`;
  if (!account) return false;
  const configured = await loadProviderConfiguration(db, String(account.org), 'ML');
  if (configured?.clientId !== application) return false;
  await db`select ml_private.record_event(${seller},${key}) recorded`;
  return true;
}

export function receiver(record: (seller: string, application: string, key: string) => Promise<boolean>) {
  return async (request: Request) => {
    if (request.method !== 'POST') return json({}, 405);
    const event = await request.json().catch(() => null);
    if (
      !event || !identifier(event.application_id) ||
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
      const accepted = await record(String(event.user_id), String(event.application_id),
        JSON.stringify([event.topic, event.resource, event._id]));
      return json({}, accepted ? 200 : 400);
    } catch {
      return json({}, 503);
    }
  };
}
if (import.meta.main) {
  const { database } = await import('../_shared/integrations/ml-server.ts');
  const db = database();
  Deno.serve(receiver((seller, application, key) => recordConfiguredEvent(db, seller, application, key)));
}
