import { json } from '../_shared/integrations/helpers.ts';

type InboxEvent = {
  seller: string;
  eventKey: string;
  paymentId: string;
  requestId: string;
  payload: { action: string; dataId: string; notificationId: string; type: 'payment' };
};

type WebhookConfig = { secret: string; now?: () => number; maxBytes?: number; maxSkewMs?: number };

const encoder = new TextEncoder();
const identifier = (value: unknown) =>
  (typeof value === 'string' || typeof value === 'number') && /^[1-9]\d{0,31}$/.test(String(value));
const hex = (bytes: Uint8Array) => Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');

function signatureParts(value: string) {
  const parts = new Map<string, string>();
  for (const field of value.split(',')) {
    const pair = field.trim().split('=');
    if (pair.length !== 2 || parts.has(pair[0])) return null;
    parts.set(pair[0], pair[1]);
  }
  const ts = parts.get('ts'), v1 = parts.get('v1');
  return parts.size === 2 && ts && /^\d{10,13}$/.test(ts) && v1 && /^[0-9a-f]{64}$/.test(v1)
    ? { ts, v1 }
    : null;
}

async function validSignature(secret: string, manifest: string, expected: string) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const actual = hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(manifest))));
  let difference = actual.length ^ expected.length;
  for (let index = 0; index < actual.length; index++) difference |= actual.charCodeAt(index) ^ (expected.charCodeAt(index) || 0);
  return difference === 0;
}

export function receiver(config: WebhookConfig, record: (event: InboxEvent) => Promise<boolean>) {
  const now = config.now ?? Date.now;
  const maxBytes = config.maxBytes ?? 64 * 1024;
  const maxSkew = config.maxSkewMs ?? 5 * 60 * 1000;
  return async (request: Request) => {
    if (request.method !== 'POST') return json({}, 405);
    const length = request.headers.get('content-length');
    if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes)) return json({}, 413);
    const raw = await request.text().catch(() => '');
    if (encoder.encode(raw).byteLength > maxBytes) return json({}, 413);
    const url = new URL(request.url);
    const ids = url.searchParams.getAll('data.id'), types = url.searchParams.getAll('type');
    const requestIds = request.headers.get('x-request-id')?.split(',') ?? [];
    const parsed = signatureParts(request.headers.get('x-signature') ?? '');
    if (ids.length !== 1 || types.length !== 1 || types[0] !== 'payment' || !identifier(ids[0]) ||
      requestIds.length !== 1 || !/^[A-Za-z0-9-]{1,128}$/.test(requestIds[0]) || !parsed) return json({}, 400);
    const timestamp = Number(parsed.ts) * (parsed.ts.length <= 10 ? 1000 : 1);
    if (!Number.isSafeInteger(timestamp) || Math.abs(now() - timestamp) > maxSkew) return json({}, 401);
    const manifest = `id:${ids[0]};request-id:${requestIds[0]};ts:${parsed.ts};`;
    if (!await validSignature(config.secret, manifest, parsed.v1)) return json({}, 401);
    let event: Record<string, unknown>;
    try { event = JSON.parse(raw); } catch { return json({}, 400); }
    const data = event.data as Record<string, unknown> | null;
    if (!event || event.type !== 'payment' || !identifier(event.user_id) || !identifier(event.id) ||
      typeof event.action !== 'string' || !/^payment\.[a-z_]+$/.test(event.action) ||
      !data || !identifier(data.id) || String(data.id) !== ids[0]) return json({}, 400);
    try {
      await record({
        seller: String(event.user_id), paymentId: ids[0], requestId: requestIds[0],
        eventKey: `${event.id}:${requestIds[0]}`,
        payload: { action: event.action, dataId: ids[0], notificationId: String(event.id), type: 'payment' },
      });
      return json({}, 200);
    } catch { return json({}, 503); }
  };
}

if (import.meta.main) {
  const { database, required } = await import('../_shared/integrations/ml-server.ts');
  const db = database();
  Deno.serve(receiver({ secret: required('MP_WEBHOOK_SECRET') }, async event => {
    const [saved] = await db`select mp_private.record_event(${event.seller},${event.eventKey},'payment',
      ${event.paymentId},${db.json(event.payload)}) saved`;
    return Boolean(saved?.saved);
  }));
}
