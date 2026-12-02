import { json, preflight } from '../_shared/integrations/helpers.ts';

type Input = { organization_id: string; conversation_id: string; model: string; tool: string;
  parameters: Record<string, unknown>; operation_key: string };
type Dependencies = {
  authenticate(request: Request): Promise<string | null>;
  prepare(input: Input & { actor: string }): Promise<Record<string, unknown>>;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const model = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const tools = new Set([
  'propose_inventory_command', 'propose_catalog_save', 'propose_order_note',
  'propose_mapping_change', 'propose_mapping_resolution', 'propose_price_change',
  'propose_listing_change', 'propose_sync_retry', 'propose_sync_resolution',
  'propose_warehouse_create', 'propose_bin_assignment',
]);
const keys = ['action', 'organization_id', 'conversation_id', 'model', 'tool', 'parameters', 'operation_key'];
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function parse(value: unknown): Input | null {
  if (!record(value) || Object.keys(value).some(key => !keys.includes(key)) || keys.some(key => !Object.hasOwn(value, key)) ||
    value.action !== 'prepare' || typeof value.organization_id !== 'string' || !uuid.test(value.organization_id) ||
    typeof value.conversation_id !== 'string' || !uuid.test(value.conversation_id) ||
    typeof value.operation_key !== 'string' || !uuid.test(value.operation_key) ||
    typeof value.model !== 'string' || !model.test(value.model) || typeof value.tool !== 'string' || !tools.has(value.tool) ||
    !record(value.parameters) || JSON.stringify(value.parameters).length > 262_144) return null;
  return value as unknown as Input;
}

export function aiActionHandler(dependencies: Dependencies) {
  return async (request: Request) => {
    const options = preflight(request);
    if (options) return options;
    if (request.method !== 'POST') return json({}, 405);
    try {
      const actor = await dependencies.authenticate(request);
      if (!actor) return json({}, 403);
      const input = parse(await request.json());
      if (!input) return json({}, 400);
      return json({ proposal: await dependencies.prepare({ ...input, actor }) });
    } catch { return json({ erro: 'Não foi possível preparar a ação.' }, 400); }
  };
}

if (import.meta.main) {
  const required = (name: string) => { const value = Deno.env.get(name); if (!value) throw Error(`missing_${name}`); return value; };
  const url = required('SUPABASE_URL'), anon = required('SUPABASE_ANON_KEY'), service = required('SUPABASE_SERVICE_ROLE_KEY');
  const serviceHeaders = { apikey: service, Authorization: `Bearer ${service}`, 'Content-Type': 'application/json' };
  Deno.serve(aiActionHandler({
    authenticate: async request => {
      const authorization = request.headers.get('authorization');
      if (!/^Bearer [^\s,]+$/i.test(authorization ?? '')) return null;
      const response = await fetch(`${url}/auth/v1/user`, { redirect: 'error', headers: { apikey: anon, Authorization: authorization! } });
      if (!response.ok) return null;
      const identity = await response.json();
      return typeof identity.id === 'string' && uuid.test(identity.id) ? identity.id : null;
    },
    prepare: async input => {
      const response = await fetch(`${url}/rest/v1/rpc/ai_prepare_operational_action`, {
        method: 'POST', headers: serviceHeaders, body: JSON.stringify({ org: input.organization_id,
          chat: input.conversation_id, actor: input.actor, model_name: input.model, tool_name: input.tool,
          params: input.parameters, operation_key: input.operation_key }),
      });
      if (!response.ok) throw Error('prepare_failed');
      const proposal = await response.json();
      if (typeof proposal !== 'string' || !uuid.test(proposal)) throw Error('prepare_invalid');
      const query = new URL(`${url}/rest/v1/ai_action_proposals`);
      query.search = new URLSearchParams({ select: 'id,organization_id,conversation_id,actor_id,tool,required_permission,parameters,preview,proposal_hash,source_hash,reinforced,status,expires_at,created_at',
        id: `eq.${proposal}`, organization_id: `eq.${input.organization_id}`, actor_id: `eq.${input.actor}` }).toString();
      const loaded = await fetch(query, { headers: serviceHeaders });
      const rows = loaded.ok ? await loaded.json() : [];
      if (!Array.isArray(rows) || rows.length !== 1) throw Error('proposal_missing');
      return rows[0];
    },
  }));
}
