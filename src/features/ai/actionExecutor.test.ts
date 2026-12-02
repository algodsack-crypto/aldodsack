import { createClient } from '@supabase/supabase-js';
import { expect, it } from 'vitest';
import { actionToolCatalog, createActionExecutor } from './actionExecutor';

const org = '10000000-0000-4000-8000-000000000001';
const actor = '20000000-0000-4000-8000-000000000001';
const chat = '30000000-0000-4000-8000-000000000001';
const proposalId = '50000000-0000-4000-8000-000000000001';

function fixture() {
  const requests: Array<{ url: URL; method: string; body: unknown }> = [];
  let signedIn = actor;
  let role = 'manager';
  const client = createClient('https://example.test', 'publishable', {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false, storageKey: crypto.randomUUID() },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      requests.push({ url, method: init?.method ?? 'GET', body });
      const endpoint = url.pathname.split('/').at(-1);
      if (endpoint === 'get_my_business_role') return Response.json(role);
      if (endpoint === 'has_permission') return Response.json(role !== 'viewer');
      if (url.pathname.includes('/functions/v1/ai-action')) return Response.json({
        proposal: {
          id: proposalId, organization_id: org, conversation_id: chat, actor_id: actor,
          tool: body.tool, required_permission: 'inventory.adjust', parameters: body.parameters,
          preview: { title: 'Ajustar estoque', affected: 1, changes: [{ label: 'Disponível', before: 8, after: 10 }] },
          proposal_hash: 'a'.repeat(64), source_hash: 'b'.repeat(64), reinforced: false,
          status: 'proposed', expires_at: '2099-01-01T00:00:00Z', created_at: '2026-12-02T00:00:00Z',
        },
      });
      if (endpoint === 'ai_execute_operational_action') return Response.json({ status: 'succeeded', affected: 1 });
      return Response.json([]);
    } },
  });
  client.auth.getSession = async () => ({
    data: { session: { user: { id: signedIn }, access_token: 'token' } }, error: null,
  }) as Awaited<ReturnType<typeof client.auth.getSession>>;
  return {
    client, requests,
    switchUser: () => { signedIn = '40000000-0000-4000-8000-000000000001'; },
    revoke: () => { role = 'viewer'; },
  };
}

it('expõe propostas estritas para todas as classes operacionais sem ferramentas de execução', () => {
  expect(actionToolCatalog.map(tool => tool.name)).toEqual([
    'propose_inventory_command', 'propose_catalog_save', 'propose_order_note',
    'propose_mapping_change', 'propose_mapping_resolution', 'propose_price_change',
    'propose_listing_change', 'propose_sync_retry', 'propose_sync_resolution',
    'propose_warehouse_create', 'propose_bin_assignment',
  ]);
  expect(actionToolCatalog.every(tool => tool.strict && tool.type === 'function' &&
    tool.parameters.additionalProperties === false)).toBe(true);
  expect(JSON.stringify(actionToolCatalog)).not.toMatch(/execute|confirm|permission|source_hash|proposal_hash/i);
});

it('prepara somente uma proposta no servidor e não chama operação antes da confirmação', async () => {
  const db = fixture();
  const executor = await createActionExecutor(db.client, org, actor, new AbortController().signal);
  const output = await executor.prepare('propose_inventory_command', {
    operation: 'adjust_in', variation_id: chat, warehouse_id: chat,
    quantity: 2, reason: 'Contagem física', destination_warehouse_id: null,
    reservation_id: null, unit_cost_minor: null, receipt_source: null,
  }, 'gpt-test', chat);
  expect(output).toMatchObject({ status: 'proposed', proposal_id: proposalId, trust: 'trusted_preview' });
  expect(db.requests.filter(({ method }) => method !== 'GET')).toHaveLength(1);
  const request = db.requests.find(({ url }) => url.pathname.includes('/functions/v1/ai-action'))!;
  expect(request.body).not.toHaveProperty('permission');
  expect(request.body).not.toHaveProperty('source_hash');
});

it('rejeita ferramenta, campos e valores forjados antes da rede', async () => {
  const db = fixture();
  const executor = await createActionExecutor(db.client, org, actor, new AbortController().signal);
  db.requests.length = 0;
  await expect(executor.prepare('stock_transfer', {}, 'gpt-test', chat)).resolves.toEqual({ status: 'unavailable' });
  await expect(executor.prepare('propose_sync_retry', { job_id: chat, organization_id: org }, 'gpt-test', chat))
    .resolves.toEqual({ status: 'invalid_arguments' });
  await expect(executor.prepare('propose_inventory_command', {
    operation: 'adjust_in', variation_id: chat, warehouse_id: chat, quantity: 0, reason: 'x',
    destination_warehouse_id: null, reservation_id: null, unit_cost_minor: null, receipt_source: null,
  }, 'gpt-test', chat)).resolves.toEqual({ status: 'invalid_arguments' });
  expect(db.requests).toHaveLength(0);
});

it('revalida ator e RBAC ao preparar e ao executar, inclusive após revogação', async () => {
  const db = fixture();
  const executor = await createActionExecutor(db.client, org, actor, new AbortController().signal);
  db.revoke();
  await expect(executor.revalidate()).rejects.toBe('permissionDenied');
  await expect(executor.execute(proposalId, 'a'.repeat(64), false)).rejects.toBe('permissionDenied');
  db.switchUser();
  await expect(executor.revalidate()).rejects.toBe('unauthenticated');
  expect(db.requests.some(({ url }) => url.pathname.endsWith('/ai_execute_operational_action'))).toBe(false);
});

it('envia confirmação exata e reutiliza o mesmo RPC idempotente em clique duplo', async () => {
  const db = fixture();
  const executor = await createActionExecutor(db.client, org, actor, new AbortController().signal);
  const first = executor.execute(proposalId, 'a'.repeat(64), true);
  const second = executor.execute(proposalId, 'a'.repeat(64), true);
  await expect(first).resolves.toEqual({ status: 'succeeded', affected: 1 });
  await expect(second).resolves.toEqual({ status: 'succeeded', affected: 1 });
  const calls = db.requests.filter(({ url }) => url.pathname.endsWith('/ai_execute_operational_action'));
  expect(calls).toHaveLength(1);
  expect(calls[0].body).toMatchObject({ proposal: proposalId, exact_hash: 'a'.repeat(64), reinforce: true });
});

