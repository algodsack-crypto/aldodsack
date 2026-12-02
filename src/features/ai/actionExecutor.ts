import type { SupabaseClient } from '@supabase/supabase-js';
import type { ReadTool } from './toolCatalog';

type Schema =
  | { type: 'string' | readonly ['string', 'null']; pattern?: string; enum?: readonly (string | null)[]; description: string }
  | { type: 'integer' | readonly ['integer', 'null']; minimum: number; maximum: number; description: string };
type ActionResult = { status: string; affected?: number; message?: string };
export type ProposalOutput = {
  status: 'proposed';
  trust: 'trusted_preview';
  proposal_id: string;
  proposal_hash: string;
  preview: Record<string, unknown>;
} | { status: 'unavailable' | 'invalid_arguments' | 'temporary' };

const uuid = (description: string): Schema => ({
  type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$', description,
});
const nullableUuid = (description: string): Schema => ({ ...uuid(description), type: ['string', 'null'] as const });
const text = (description: string, pattern = '^[^\\x00-\\x1f\\x7f]{1,500}$'): Schema => ({ type: 'string', pattern, description });
const nullableText = (description: string): Schema => ({ type: ['string', 'null'] as const, pattern: '^[^\\x00-\\x1f\\x7f]{1,500}$', description });
const integer = (description: string, minimum = 0, maximum = 2_147_483_647): Schema => ({ type: 'integer', minimum, maximum, description });
const nullableInteger = (description: string, minimum = 0, maximum = 2_147_483_647): Schema =>
  ({ type: ['integer', 'null'] as const, minimum, maximum, description });
const choice = (description: string, ...values: string[]): Schema => ({ type: 'string', enum: values, description });

function tool(name: string, description: string, properties: Record<string, Schema>): ReadTool {
  return { type: 'function', name, description, strict: true,
    parameters: { type: 'object', properties: properties as ReadTool['parameters']['properties'],
      required: Object.keys(properties), additionalProperties: false } };
}

export const actionToolCatalog: ReadTool[] = [
  tool('propose_inventory_command', 'Prepara, sem executar, uma movimentação de estoque.', {
    operation: choice('Operação.', 'adjust_in', 'adjust_out', 'transfer', 'receipt', 'damage', 'repair', 'incoming', 'in_transit', 'reserve', 'release', 'capture', 'sale'),
    variation_id: uuid('Variação do catálogo.'), warehouse_id: uuid('Depósito de origem.'),
    quantity: integer('Quantidade inteira positiva.', 1), reason: text('Motivo operacional.'),
    destination_warehouse_id: nullableUuid('Depósito de destino para transferência.'),
    reservation_id: nullableUuid('Reserva para liberar ou capturar.'),
    unit_cost_minor: nullableInteger('Custo unitário em centavos para recebimento.'),
    receipt_source: nullableText('Origem do recebimento.'),
  }),
  tool('propose_catalog_save', 'Prepara, sem executar, criação ou edição de produto e variação.', {
    product_id: nullableUuid('Produto existente; nulo para criar.'), variation_id: nullableUuid('Variação existente; nulo para criar.'),
    sku: text('SKU.', '^[^\\x00-\\x1f\\x7f]{1,80}$'),
    name: text('Nome do produto.'), ean: nullableText('EAN opcional.'), cost_minor: integer('Custo em centavos.'),
    minimum_stock: integer('Estoque mínimo.'), reorder_point: integer('Ponto de reposição.'), maximum_stock: integer('Estoque máximo.'),
  }),
  tool('propose_order_note', 'Prepara, sem executar, uma nota interna em pedido.', {
    order_id: uuid('Pedido interno.'), note: text('Nota interna.', '^[^\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]{1,2000}$'),
  }),
  tool('propose_mapping_change', 'Prepara, sem executar, vínculo ou desvínculo de anúncio.', {
    channel: choice('Canal.', 'ML', 'Shopee'), account_id: uuid('Conta do canal.'),
    external_listing_id: text('Anúncio externo.'), external_variation_id: text('Variação externa.'),
    variation_id: nullableUuid('Variação interna; nulo desvincula.'), reason: text('Motivo.'),
  }),
  tool('propose_mapping_resolution', 'Prepara, sem executar, resolução de sugestões de vínculo.', {
    suggestion_ids: text('UUIDs separados por vírgula.', '^[0-9a-fA-F,-]{36,7399}$'),
    variation_id: nullableUuid('Variação escolhida quando aplicável.'), decision: choice('Decisão.', 'map', 'reject'),
  }),
  tool('propose_price_change', 'Prepara, sem executar, até 500 alterações de preço.', {
    changes_json: text('Array JSON tipado de preços.', '^\\[[\\s\\S]{2,50000}\\]$'),
  }),
  tool('propose_listing_change', 'Prepara, sem executar, até 500 alterações de anúncios.', {
    commands_json: text('Array JSON tipado de comandos de anúncio.', '^\\[[\\s\\S]{2,100000}\\]$'),
  }),
  tool('propose_sync_retry', 'Prepara, sem executar, nova tentativa de sincronização.', { job_id: uuid('Tarefa de sincronização.') }),
  tool('propose_sync_resolution', 'Prepara, sem executar, resolução de conflito de sincronização.', {
    conflict_id: uuid('Conflito.'), resolution: choice('Fonte vencedora.', 'central', 'external'),
    expected_source_version: integer('Versão de origem observada.', 0),
  }),
  tool('propose_warehouse_create', 'Prepara, sem executar, criação de depósito.', { name: text('Nome do depósito.') }),
  tool('propose_bin_assignment', 'Prepara, sem executar, endereço de armazenamento de um SKU.', {
    variation_id: uuid('Variação.'), warehouse_id: uuid('Depósito.'), bin_code: text('Endereço interno.'),
  }),
];

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function valid(schema: Schema, value: unknown) {
  const types = (Array.isArray(schema.type) ? schema.type : [schema.type]) as readonly string[];
  if (value === null) return types.includes('null');
  if (types.includes('integer')) return typeof value === 'number' && Number.isSafeInteger(value) &&
    value >= ('minimum' in schema ? schema.minimum : Number.MIN_SAFE_INTEGER) &&
    value <= ('maximum' in schema ? schema.maximum : Number.MAX_SAFE_INTEGER);
  if (!types.includes('string') || typeof value !== 'string') return false;
  return (!('pattern' in schema) || !schema.pattern || new RegExp(schema.pattern).test(value)) &&
    (!('enum' in schema) || !schema.enum || schema.enum.includes(value));
}

function parse(tool: ReadTool, raw: unknown) {
  if (!record(raw)) return null;
  const keys = Object.keys(tool.parameters.properties);
  if (Object.keys(raw).some(key => !keys.includes(key)) || keys.some(key => !Object.hasOwn(raw, key))) return null;
  if (keys.some(key => !valid(tool.parameters.properties[key], raw[key]))) return null;
  return raw;
}

export async function createActionExecutor(client: SupabaseClient, organizationId: string, userId: string, signal: AbortSignal) {
  const tools = new Map(actionToolCatalog.map(item => [item.name, item]));
  const inFlight = new Map<string, Promise<ActionResult>>();
  function active() { if (signal.aborted) throw 'cancelled'; }
  async function session() {
    active();
    const { data, error } = await client.auth.getSession();
    active();
    if (error || data.session?.user.id !== userId || !data.session.access_token) throw 'unauthenticated';
    return data.session.access_token;
  }
  async function permitted() {
    const bearer = await session();
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    const role = await client.rpc('get_my_business_role', { org_id: organizationId }, { get: true })
      .setHeader('Authorization', `Bearer ${bearer}`).abortSignal(requestSignal);
    active();
    if (role.error?.code === '42501' || role.data === 'viewer') throw 'permissionDenied';
    if (role.error || typeof role.data !== 'string') throw 'temporary';
    const grant = await client.rpc('has_permission', { org_id: organizationId, module_name: 'ai', action_name: 'operate' }, { get: true })
      .setHeader('Authorization', `Bearer ${bearer}`).abortSignal(requestSignal);
    active();
    if (grant.error?.code === '42501' || grant.data !== true) throw 'permissionDenied';
    if (grant.error) throw 'temporary';
    return bearer;
  }
  await permitted();
  return {
    tools: actionToolCatalog,
    revalidate: permitted,
    async prepare(name: string, raw: unknown, model: string, conversationId: string): Promise<ProposalOutput> {
      const selected = tools.get(name);
      if (!selected) return { status: 'unavailable' };
      const parameters = parse(selected, raw);
      if (!parameters || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(model) ||
        !/^[0-9a-fA-F-]{36}$/.test(conversationId)) return { status: 'invalid_arguments' };
      const bearer = await permitted();
      const response = await client.functions.invoke('ai-action', {
        body: { action: 'prepare', organization_id: organizationId, conversation_id: conversationId,
          model, tool: name, parameters, operation_key: crypto.randomUUID() },
        headers: { Authorization: `Bearer ${bearer}` },
      });
      active();
      const proposal = record(response.data) && record(response.data.proposal) ? response.data.proposal : null;
      if (response.error?.context?.status === 403) throw 'permissionDenied';
      if (response.error || !proposal || typeof proposal.id !== 'string' ||
        typeof proposal.proposal_hash !== 'string' || !record(proposal.preview)) return { status: 'temporary' };
      return { status: 'proposed', trust: 'trusted_preview', proposal_id: proposal.id,
        proposal_hash: proposal.proposal_hash, preview: proposal.preview };
    },
    async execute(proposal: string, exactHash: string, reinforce: boolean): Promise<ActionResult> {
      if (!/^[0-9a-fA-F-]{8,64}$/.test(proposal) || !/^[a-f0-9]{64}$/.test(exactHash)) throw 'invalidRequest';
      const existing = inFlight.get(proposal);
      if (existing) return existing;
      const operation = (async () => {
        const bearer = await permitted();
        const result = await client.rpc('ai_execute_operational_action', {
          proposal, exact_hash: exactHash, reinforce,
        }).setHeader('Authorization', `Bearer ${bearer}`).abortSignal(AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
        active();
        if (result.error?.code === '42501') throw 'permissionDenied';
        if (result.error?.code === '40001') throw 'stale';
        if (result.error || !record(result.data) || typeof result.data.status !== 'string') throw 'temporary';
        return result.data as ActionResult;
      })();
      inFlight.set(proposal, operation);
      try { return await operation; } finally { inFlight.delete(proposal); }
    },
  };
}

