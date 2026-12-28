import type { SupabaseClient } from '@supabase/supabase-js';
import { agendaBucket, cachedAgenda, isCancelled, labelState, localDay, type Order } from '../orders/dispatchAgenda';
import credentialPattern from './credential-pattern.txt?raw';
import { MAX_TOOL_LIMIT, MAX_TOOL_OFFSET, MAX_TOOL_OUTPUT_BYTES, readToolCatalog, type ReadSource, type ReadTool } from './toolCatalog';

type Scalar = string | number | boolean | null;
type Row = Record<string, Scalar>;
export type ReadOutput =
  | { status: 'ok'; trust: 'untrusted'; rows: Row[]; next_offset: number | null }
  | { status: 'unavailable' | 'invalid_arguments' | 'temporary' };

const credential = new RegExp(credentialPattern.trim(), 'i');
const unavailable = { status: 'unavailable' } as const;
const invalidArguments = { status: 'invalid_arguments' } as const;
const temporary = { status: 'temporary' } as const;
const bytes = (value: string) => new TextEncoder().encode(value).length;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseArguments(tool: ReadTool, raw: unknown) {
  if (!isRecord(raw)) return null;
  const args: Record<string, string | number> = {};
  const { properties } = tool.parameters;
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(properties, key)) return null;
  }
  for (const [key, schema] of Object.entries(properties)) {
    const value = Object.hasOwn(raw, key) ? raw[key] : null;
    if (value === null && schema.type !== 'string') continue;
    if ('minimum' in schema) {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) ||
        value < schema.minimum || value > schema.maximum) return null;
    } else if (typeof value !== 'string' ||
      (schema.pattern && new RegExp(schema.pattern).exec(value)?.[0] !== value) ||
      (schema.enum && !schema.enum.includes(value))) return null;
    args[key] = value;
  }
  if (typeof args.start_date === 'string' && typeof args.end_date === 'string') {
    const dates = [args.start_date, args.end_date];
    const [start, end] = dates.map(date => Date.parse(date + 'T00:00:00Z'));
    if (![start, end].every((time, index) => Number.isFinite(time) &&
      dates[index] >= '0001-01-01' && new Date(time).toISOString().startsWith(dates[index])) ||
      end <= start || end - start > 366 * 86_400_000) return null;
  }
  return args;
}

function decimalField(field: string) {
  return field.endsWith('_minor') || field === 'price' || field === 'margin_percent';
}

function projection(fields: string[]) {
  // Cast in Postgres, before the JSON parser can round a bigint or numeric.
  return fields.map(field => decimalField(field) ? `${field}::text` : field).join(',');
}

function cleanValue(value: unknown): Scalar {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string' || value.length > 8_192) return null;
  const clean = value.replace(/\p{Cf}/gu, '').replace(/\p{Cc}/gu, ' ');
  if (credential.test(clean) || credential.test(value)) return null;
  const redacted = clean
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[e-mail removido]')
    .replace(/(\bCPF[\s:=]*)\d{11}(?!\d)|(\bCNPJ[\s:=]*)\d{14}(?!\d)/gi, '$1$2[documento removido]')
    .replace(/(\b(?:whats\s*app|telefone|tel\.?|celular)[\s:=]*)\+?(?:55[\s.-]*)?(?:\(\d{2}\)|\d{2})[\s.-]*9?\d{4}[\s.-]?\d{4}(?!\d)/gi, '$1[telefone removido]')
    .replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b|\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g, '[documento removido]')
    .replace(/(?<![\p{L}\p{N}])(?:\+55[ -]?)?(?:\(\d{2}\)[ -]?|\d{2}[ -])9?\d{4}[- ]\d{4}(?!\p{N})/gu, '[telefone removido]')
    .replace(/https?:\/\/[^\s]+/gi, '[URL removida]');
  return Array.from(redacted).slice(0, 160).join('');
}

export function sanitizeToolArguments(args: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(args).map(([key, value]) => [key, cleanValue(value)]));
}

export function sanitizeToolText(value: string) {
  return cleanValue(value) as string | null;
}

const sharedIdentifierOwners: Record<string, { table: string; column: string }> = {
  variation_id: { table: 'variations', column: 'id' },
  warehouse_id: { table: 'warehouses', column: 'id' },
  kit_id: { table: 'variations', column: 'id' },
  order_id: { table: 'orders', column: 'id' },
  external_order_id: { table: 'orders', column: 'external_order_id' },
  external_listing_id: { table: 'listings', column: 'external_listing_id' },
};
const toolIdentifierOwners: Record<string, Record<string, { table: string; column: string }>> = {
  read_catalog: { sku: { table: 'variations', column: 'sku' } },
  read_orders: { id: { table: 'orders', column: 'id' } },
  read_warehouses: { id: { table: 'warehouses', column: 'id' } },
};

export async function createReadToolGateway(
  client: SupabaseClient, organizationId: string, userId: string, signal: AbortSignal,
  sources: readonly ReadSource[] = [],
) {
  const selected = readToolCatalog.filter(item => sources.includes(item.module));
  if (!selected.length) return {
    tools: [] as ReadTool[],
    used: new Set<string>(),
    revalidate: async () => {},
    execute: async (_name: string, _raw: unknown, _namespace?: string): Promise<ReadOutput> => unavailable,
  };
  function checkActive() {
    if (signal.aborted) throw 'cancelled';
  }

  async function session() {
    checkActive();
    const { data, error } = await client.auth.getSession();
    checkActive();
    if (error || data.session?.user.id !== userId || !data.session.access_token) throw 'unauthenticated';
    return data.session.access_token;
  }

  function headersFor(bearer: string) {
    return {
      authorization: `Bearer ${bearer}`,
      signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
    };
  }

  const scope = { org_id: organizationId };
  const auth = headersFor(await session());
  // Pin this actor's JWT even if the shared client's session changes during a request.
  const membership = await client.rpc('get_my_business_role', scope, { get: true })
    .setHeader('Authorization', auth.authorization).abortSignal(auth.signal);
  checkActive();
  if (membership.error?.code === '42501') throw 'permissionDenied';
  if (membership.error || typeof membership.data !== 'string') throw 'temporary';
  const grants = await client.from('role_permissions').select('module,action').eq('role', membership.data)
    .setHeader('Authorization', auth.authorization).abortSignal(auth.signal);
  checkActive();
  const permissions = grants.data;
  if (grants.error || !Array.isArray(permissions)) throw 'temporary';
  const granted = (module: string, action: string) =>
    permissions.some(row => (row.module === module || row.module === '*') &&
      (row.action === action || row.action === '*'));
  if (!granted('ai', 'operate')) throw 'permissionDenied';
  const allowed = new Map(selected.filter(item => granted(item.module, 'read'))
    .map(item => [item.tool.name, item]));

  async function has(module: string, action: string, auth: ReturnType<typeof headersFor>) {
    const result = await client.rpc('has_permission', { ...scope, module_name: module, action_name: action }, { get: true })
      .setHeader('Authorization', auth.authorization).abortSignal(auth.signal);
    checkActive();
    if (result.error?.code === '42501') return false;
    if (result.error || typeof result.data !== 'boolean') throw 'temporary';
    return result.data;
  }

  const used = new Set<string>();
  return {
    tools: Array.from(allowed.values(), ({ tool }) => tool),
    used,
    async revalidate(previous: string[] = []) {
      const current = headersFor(await session());
      const grants = await Promise.all([
        has('ai', 'operate', current), ...Array.from(new Set([...used, ...previous]), module => has(module, 'read', current)),
      ]);
      if (grants.includes(false)) throw 'permissionDenied';
    },
    async execute(name: string, raw: unknown, namespace?: string): Promise<ReadOutput> {
      checkActive();
      const target = allowed.get(name);
      if (namespace !== undefined || !target) return unavailable;
      const args = parseArguments(target.tool, raw);
      if (!args) return invalidArguments;
      const current = headersFor(await session());
      if (!await has('ai', 'operate', current)) throw 'permissionDenied';
      if (!await has(target.module, 'read', current)) return unavailable;
      const { source } = target;
      for (const [field, value] of Object.entries(args)) {
        const owner = toolIdentifierOwners[name]?.[field] ?? sharedIdentifierOwners[field];
        if (!owner || value === undefined) continue;
        const parent = await client.from(owner.table).select(`organization_id,${owner.column}`)
          .eq('organization_id', organizationId).eq(owner.column, value).range(0, 0)
          .setHeader('Authorization', current.authorization).abortSignal(current.signal);
        checkActive();
        if (parent.error?.code === '42501') return unavailable;
        if (parent.error || !Array.isArray(parent.data)) return temporary;
        const ownerRow: unknown = parent.data[0];
        if (parent.data.length !== 1 || !isRecord(ownerRow) || ownerRow.organization_id !== organizationId ||
          String(ownerRow[owner.column]) !== (owner.column === 'id' ? String(value).toLowerCase() : String(value)))
          return unavailable;
      }

      if ('rpc' in source && source.rpc === 'fiscal_queue') {
        // Aggregate locally using the same dispatch rules as the fiscal page. No customer records leave the ERP.
        const today = localDay(new Date());
        const counts = new Map<string, Record<string, number>>();
        const seen = new Set<string>();
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
        for (let offset = 0; ; offset += 500) {
          const page = await client.rpc('fiscal_queue', {
            ...scope, result_offset: offset, result_limit: 500,
          }, { get: true }).select('id,dispatch_at,agenda_checked_at,shipment_status,shipment_substatus,logistic_type,remote_order_status')
            .setHeader('Authorization', current.authorization).abortSignal(deadline);
          checkActive();
          if (page.error?.code === '42501') return unavailable;
          if (page.error || !Array.isArray(page.data) || page.data.length > 500) return temporary;
          for (const row of page.data as Order[]) {
            if (!row?.id || seen.has(row.id)) return temporary;
            seen.add(row.id);
            const agenda = cachedAgenda(row);
            const bucket = agendaBucket(agenda, today);
            if (bucket === 'excluded' || isCancelled(agenda)) continue;
            const state = labelState(agenda);
            const summary = counts.get(bucket) ?? { orders: 0 };
            summary.orders++;
            summary[state] = (summary[state] ?? 0) + 1;
            counts.set(bucket, summary);
          }
          if (page.data.length < 500) break;
        }
        used.add(target.module);
        return { status: 'ok', trust: 'untrusted', next_offset: null,
          rows: Array.from(counts, ([bucket, summary]) => ({ bucket, ...summary })) };
      }

      const offset = Number(args.offset ?? 0);
      const limit = Math.min(Number(args.limit ?? 20), MAX_TOOL_LIMIT);
      let result;
      if ('table' in source) {
        let query = client.from(source.table).select(projection(['organization_id', ...source.projection]))
          .eq('organization_id', organizationId);
        for (const column of Object.keys(source.filters)) {
          if (args[column] !== undefined) query = query.eq(column, args[column]);
        }
        for (const sort of source.order) {
          query = sort.startsWith('-') ? query.order(sort.slice(1), { ascending: false }) : query.order(sort);
        }
        result = await query.range(offset, offset + limit)
          .setHeader('Authorization', current.authorization).abortSignal(current.signal);
      } else {
        const sync = source.rpc === 'ai_read_sync_jobs';
        result = await client.rpc(source.rpc, {
          ...scope,
          ...(!sync && { period_start: args.start_date, period_end: args.end_date }),
          page_limit: limit + 1, page_offset: offset,
          ...(args.channel && { channel_filter: args.channel }),
        }, { get: true }).select(projection(sync ? ['organization_id', ...source.projection] : source.projection))
          .setHeader('Authorization', current.authorization).abortSignal(current.signal);
      }
      checkActive();
      if (result.error?.code === '42501') return unavailable;
      if (result.error || !Array.isArray(result.data) || result.data.length > limit + 1) return temporary;
      const rowsFromDb: unknown[] = result.data;
      const sourceRows = rowsFromDb.filter(isRecord);
      if (sourceRows.length !== rowsFromDb.length || sourceRows.some(row =>
        ('table' in source || source.rpc === 'ai_read_sync_jobs' || Object.hasOwn(row, 'organization_id')) &&
        row.organization_id !== organizationId)) return unavailable;
      let size = 0;
      const rows: Row[] = [];
      for (const row of sourceRows.slice(0, limit)) {
        const projected: Row = {};
        for (const field of source.projection) {
          if (!Object.hasOwn(row, field)) continue;
          const value: unknown = row[field];
          if ((typeof value === 'number' && (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)) ||
            (decimalField(field) && value !== null &&
              (typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(value)))) return temporary;
          projected[field] = cleanValue(value);
        }
        size += bytes(JSON.stringify(projected)) + 1;
        if (size > MAX_TOOL_OUTPUT_BYTES - 256) break;
        rows.push(projected);
      }
      const next = offset + rows.length;
      used.add(target.module);
      return {
        status: 'ok', trust: 'untrusted', rows,
        next_offset: rows.length && result.data.length > rows.length && next <= MAX_TOOL_OFFSET ? next : null,
      };
    },
  };
}
