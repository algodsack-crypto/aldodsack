import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import AiPage, { erpCalendar } from './AiPage';
import { useAiConversation } from './useAiConversation';
import * as native from '../../lib/chatgpt';

vi.mock('../../lib/chatgpt', () => ({
  chatGptSession: vi.fn(),
  chatGptListModels: vi.fn(),
  chatGptRespond: vi.fn(),
  chatGptCancel: vi.fn(),
}));

type Row = Record<string, unknown>;
const readGrants = ['catalog', 'inventory', 'orders', 'listings', 'mappings', 'pricing', 'sync', 'reports']
  .map(module => ({ role: 'operator', module, action: 'read' }));
function database() {
  const denied = new Set<string>();
  const sales = vi.fn((_args: Row) => ({ data: [{ orders: 123, channel: 'ML', customer_name: 'Privado' }] }));
  let deviceFailure = false;
  let deleteFailure = false;
  const deletedConversations: string[] = [];
  const proposalReads: Array<() => void> = [];
  let holdProposalReads = false;
  const tables: Record<string, Row[]> = {
    ai_conversations: [
      { id: 'other', organization_id: 'other', archived: false, title: 'Outra organização' },
    ],
    ai_messages: [],
    ai_action_proposals: [],
    role_permissions: [...readGrants, { role: 'operator', module: 'ai', action: 'operate' }],
    ai_model_preferences: [{ organization_id: 'org', user_id: 'me', preferred_model: 'b' }],
  };
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'me' }, access_token: 'fixture' } } }) },
    functions: { invoke: async (name: string, options: { body: Record<string, unknown> }) => {
      expect(name).toBe('ai-action');
      const proposal = { id: crypto.randomUUID(), organization_id: 'org', conversation_id: options.body.conversation_id,
        actor_id: 'me', tool: 'inventory_command', required_permission: 'inventory.adjust', parameters: options.body.parameters,
        preview: { title: 'Ajustar estoque', scope: 'SKU A · Principal', affected: 1,
          changes: [{ label: 'Disponível', before: 8, after: 10 }], effect: 'Ajuste central.' },
        proposal_hash: 'a'.repeat(64), source_hash: 'b'.repeat(64), reinforced: false, status: 'proposed',
        expires_at: '2099-01-01T00:00:00Z', created_at: '2026-12-02T00:00:00Z' };
      tables.ai_action_proposals.push(proposal);
      return { data: { proposal }, error: null };
    } },
    rpc(name: string, args: Record<string, string>) {
      if (name === 'report_sales') return {
        select: () => ({ setHeader: () => ({ abortSignal: () => sales(args) }) }),
      };
      if (name === 'ai_delete_conversation') {
        deletedConversations.push(args.conversation);
        if (deleteFailure) return { data: false, error: { code: '42501' } };
        const index = tables.ai_conversations.findIndex(
          row => row.organization_id === args.org && row.id === args.conversation,
        );
        if (index < 0) return { data: false, error: null };
        tables.ai_conversations.splice(index, 1);
        tables.ai_messages = tables.ai_messages.filter(row => row.conversation_id !== args.conversation);
        return { data: true, error: null };
      }
      if (name === 'get_my_business_role' || name === 'has_permission') return {
        setHeader: () => ({
          abortSignal: async () => ({ data: name === 'has_permission' ? !denied.has(args.module_name) : 'operator' }),
        }),
      };
      if (name === 'ai_execute_operational_action') return {
        setHeader: () => ({ abortSignal: async () => ({ data: { status: 'succeeded', affected: 1 }, error: null }) }),
      };
      expect(name).toBe('ai_append_message');
      const rows = tables.ai_messages.filter(
        (r) => r.organization_id === args.org && r.conversation_id === args.conversation,
      );
      if ((rows.at(-1)?.id ?? null) !== args.previous) return { data: null, error: { code: '40001' } };
      if (deviceFailure && args.sender === 'device') {
        deviceFailure = false;
        return { data: null, error: { code: '08006' } };
      }
      const id = crypto.randomUUID();
      tables.ai_messages.push({
        id,
        organization_id: args.org,
        conversation_id: args.conversation,
        role: 'user',
        device_reply: args.sender === 'device',
        content: args.body,
      });
      return { data: id, error: null };
    },
    from(table: string) {
      let rows = tables[table].slice();
      let patch: Row | undefined;
      function result() {
        if (patch) rows.forEach((row) => Object.assign(row, patch));
        return { data: rows, error: null };
      }
      const chain = {
        setHeader: () => chain,
        abortSignal: () => chain,
        select: () => chain,
        order: () => chain,
        eq(key: string, value: unknown) {
          rows = rows.filter((r) => r[key] === value);
          return chain;
        },
        insert(value: Row) {
          const row = { id: crypto.randomUUID(), created_by: 'me', shared: false, archived: false, ...value };
          tables[table].push(row);
          rows = [row];
          return chain;
        },
        update(value: Row) {
          patch = value;
          return chain;
        },
        range(a: number, b: number) {
          rows = rows.slice(a, b + 1);
          return chain;
        },
        maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
        single: () => Promise.resolve({ data: result().data[0], error: null }),
        then(resolve: (value: ReturnType<typeof result>) => void) {
          const value = result();
          if (table === 'ai_action_proposals' && holdProposalReads) proposalReads.push(() => resolve(value));
          else resolve(value);
        },
      };
      return chain;
    },
  } as unknown as SupabaseClient;
  return {
    tables,
    client,
    denied,
    sales,
    deletedConversations,
    failNextReply: () => { deviceFailure = true; },
    failNextDelete: () => { deleteFailure = true; },
    holdProposalReads: () => { holdProposalReads = true; },
    resolveProposalRead: (index: number) => proposalReads[index]?.(),
    proposalReadCount: () => proposalReads.length,
  };
}
const mount = (
  client: SupabaseClient,
  role: 'operator' | 'viewer' = 'operator',
  onSettings: () => void = () => {},
) => render(<AiPage client={client} organizationId="org" userId="me" role={role} onSettings={onSettings} />);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function openAiSettings(modelName = 'Modelo B') {
  const trigger = screen.getByRole('button', { name: 'Configurações da IA' });
  if (trigger.getAttribute('aria-expanded') === 'false') fireEvent.click(trigger);
  return screen.findByRole('option', { name: modelName });
}

function ConversationDeletionHarness({ client }: { client: SupabaseClient }) {
  const chat = useAiConversation(client, 'org', 'me', true, () => {}, () => {});
  return (
    <>
      <output aria-label="Conversa selecionada">{chat.selected?.id ?? 'nenhuma'}</output>
      <button type="button" onClick={() => chat.select('beta')}>Selecionar beta</button>
      <button type="button" onClick={() => void chat.manage('delete', '', 'alpha')}>Excluir alpha capturada</button>
      <button type="button" onClick={() => void chat.manage('delete', '', 'beta')}>Excluir beta capturada</button>
      <button type="button" onClick={() => void chat.manage('rename', 'Alpha renomeada', 'alpha')}>
        Renomear alpha capturada
      </button>
      {chat.error && <p role="alert">{chat.error}</p>}
    </>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(native.chatGptCancel).mockResolvedValue(undefined);
  vi.mocked(native.chatGptSession).mockResolvedValue({
    status: 'connected',
    planUsageEnabled: true,
    email: 'user@example.test',
    workspace: null,
    activeProfileId: 'one',
    profiles: [],
    remoteRevocationConfirmed: null,
  });
  vi.mocked(native.chatGptListModels).mockResolvedValue([
    { slug: 'a', displayName: 'Modelo A' },
    { slug: 'b', displayName: 'Modelo B' },
  ]);
});
afterEach(cleanup);

it('oferece automaticamente as consultas permitidas sem ferramentas de alteração', async () => {
  const user = userEvent.setup();
  const { client } = database();
  const onSettings = vi.fn();
  vi.mocked(native.chatGptRespond).mockResolvedValue('Resposta');
  const view = mount(client, 'operator', onSettings);
  await user.click(screen.getByRole('button', { name: 'Configurações da IA' }));
  await openAiSettings();
  const dialog = screen.getByRole('dialog', { name: 'Configurações da IA' });
  expect(dialog.textContent).toContain('Conectado');
  expect(dialog.textContent).toContain('user@example.test');
  expect(dialog.querySelector('select')?.value).toBe('b');
  await user.click(screen.getByRole('button', { name: 'Gerenciar autenticação completa' }));
  expect(onSettings).toHaveBeenCalledTimes(1);

  const composer = view.container.querySelector('.ai-composer')!;
  expect(composer.contains(screen.getByLabelText('Mensagem'))).toBe(true);
  expect(screen.queryByRole('group', { name: 'Fontes operacionais para esta mensagem' })).toBeNull();
  expect(screen.queryByLabelText('Contexto operacional')).toBeNull();
  expect(screen.queryByRole('checkbox', { name: 'Preparar ações controladas' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Analisar estoque' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Revisar pedidos' })).toBeNull();

  change('Mensagem', 'Olá');
  click('Enviar');
  await screen.findByText('Resposta');
  const request = vi.mocked(native.chatGptRespond).mock.calls[0][2];
  expect(request.operationalContext).toContain('America/Sao_Paulo');
  expect(request.tools?.map(tool => tool.name)).toContain('read_sales_report');
  expect(request.tools?.map(tool => tool.name)).not.toContain('read_audit');
  expect(request.tools?.every(tool => tool.name.startsWith('read_'))).toBe(true);
});

it('usa o modelo escolhido, transmite análise e continua o histórico em outro dispositivo', async () => {
  const { client, tables } = database();
  let finish!: (text: string) => void;
  vi.mocked(native.chatGptRespond).mockImplementation(async (_org, _id, _request, emit) => {
    emit({ type: 'text', delta: 'Venda parcial' });
    emit({ type: 'toolCall', namespace: 'orders', name: 'read', arguments: {}, callId: 'one' });
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const first = mount(client);
  await openAiSettings();
  await waitFor(() => expect((screen.getByLabelText('Modelo selecionado') as HTMLSelectElement).value).toBe('b'));
  change('Modelo selecionado', 'a');
  change('Mensagem', 'Resuma a venda');
  click('Enviar');
  expect((await screen.findByText('Venda parcial')).closest('.is-assistant')).toBeTruthy();
  expect(native.chatGptRespond).toHaveBeenCalledWith(
    'org',
    expect.any(String),
    {
      expectedActiveProfileId: 'one',
      expectedUserId: 'me',
      model: 'a',
      tools: expect.any(Array),
      operationalContext: expect.any(String),
      messages: [{ role: 'user', content: 'Resuma a venda' }],
    },
    expect.any(Function),
  );
  expect(tables.ai_messages.map((r) => r.content)).toEqual(['Resuma a venda']);
  await act(async () => finish('Venda concluída'));
  await screen.findByText('Venda concluída');
  first.unmount();
  mount(client, 'viewer');
  await screen.findByText('Venda concluída');
  expect(screen.queryByText('Outra organização')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Enviar' })).toBeNull();
  expect(tables.ai_messages.map((r) => r.content)).toEqual(['Resuma a venda', 'Venda concluída']);
  expect(JSON.stringify(tables)).not.toMatch(/orders\.read|user@example/);
});

it('cancela a requisição e tenta novamente sem duplicar a pergunta nem gravar a resposta parcial', async () => {
  const { client, tables } = database();
  let end!: (reason: string) => void;
  vi.mocked(native.chatGptRespond)
    .mockImplementationOnce(async (_org, _id, _request, emit) => {
      emit({ type: 'text', delta: 'Parcial' });
      return new Promise((_resolve, reject) => {
        end = reject;
      });
    })
    .mockResolvedValueOnce('Completa');
  vi.mocked(native.chatGptCancel).mockImplementation(async () => {
    end('cancelled');
  });
  mount(client);
  await openAiSettings();
  change('Mensagem', 'Pergunta');
  click('Enviar');
  await screen.findByText('Parcial');
  click('Cancelar');
  await screen.findByText(/Resposta cancelada/);
  expect(native.chatGptCancel).toHaveBeenCalledWith(expect.any(String));
  click('Tentar novamente');
  await screen.findByText('Completa');
  expect(tables.ai_messages.map((r) => r.content)).toEqual(['Pergunta', 'Completa']);
});

it.each([
  ['limitReached', 'Limite atingido'],
  ['reconnectRequired', 'Reconexão necessária'],
])('mostra %s sem texto bruto nem fallback', async (code, label) => {
  const { client } = database();
  vi.mocked(native.chatGptRespond).mockRejectedValue(code);
  mount(client);
  await openAiSettings();
  change('Mensagem', 'Analisar');
  click('Enviar');
  await screen.findAllByText(new RegExp(label));
  await screen.findByRole('button', { name: 'Tentar novamente' });
  change('Mensagem', 'Outra pergunta');
  expect((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Tentar novamente' }) as HTMLButtonElement).disabled).toBe(true);
  expect(native.chatGptRespond).toHaveBeenCalledTimes(1);
});

it('rejeita credenciais antes da gravação e do envio', async () => {
  const { client, tables } = database();
  mount(client);
  await openAiSettings();
  change('Mensagem', 'access_token: confidential');
  click('Enviar');
  await screen.findByText(/credenciais/i);
  expect(tables.ai_messages).toHaveLength(0);
  expect(native.chatGptRespond).not.toHaveBeenCalled();
});

it('cria, renomeia, busca e arquiva a conversa da organização no workspace', async () => {
  const { client, tables } = database();
  const view = mount(client);
  await openAiSettings();
  expect(view.container.querySelector('.ai-workspace')).toBeTruthy();
  expect(view.container.querySelector('.ai-conversation-sidebar')).toBeTruthy();
  expect(view.container.querySelector('.ai-conversation-pane')).toBeTruthy();
  expect(view.container.querySelector('.ai-messages')).toBeTruthy();
  expect(view.container.querySelector('.ai-composer')).toBeTruthy();
  click('Novo chat');
  await screen.findByRole('button', { name: 'Renomear Conversa sem título' });
  click('Renomear Conversa sem título');
  change('Novo título da conversa', 'Inventário');
  click('Salvar título');
  await waitFor(() => expect(tables.ai_conversations.some((row) => row.title === 'Inventário')).toBe(true));
  change('Buscar conversas', 'outra');
  expect(screen.queryByRole('button', { name: 'Inventário' })).toBeNull();
  change('Buscar conversas', '');
  await screen.findByRole('button', { name: 'Inventário' });
  click('Arquivar Inventário');
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Inventário' })).toBeNull());
});

it('restaura foco em controle habilitado após renomear com transição busy', async () => {
  const user = userEvent.setup();
  const { client, tables } = database();
  tables.ai_conversations.push(
    { id: 'alpha', organization_id: 'org', title: 'Alpha', archived: false, shared: false, created_by: 'me' },
  );
  mount(client);
  await screen.findByRole('heading', { name: 'Alpha' });

  await user.click(screen.getByRole('button', { name: 'Renomear Alpha' }));
  await user.clear(screen.getByRole('textbox', { name: 'Novo título da conversa' }));
  await user.type(screen.getByRole('textbox', { name: 'Novo título da conversa' }), 'Alpha atualizada');
  await user.click(screen.getByRole('button', { name: 'Salvar título' }));

  const restored = await screen.findByRole('button', { name: 'Renomear Alpha atualizada' });
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect((restored as HTMLButtonElement).disabled).toBe(false);
});

it('restaura foco na conversa habilitada após excluir com transição busy', async () => {
  const user = userEvent.setup();
  const { client, tables } = database();
  tables.ai_conversations.push(
    { id: 'alpha', organization_id: 'org', title: 'Alpha', archived: false, shared: false, created_by: 'me' },
    { id: 'beta', organization_id: 'org', title: 'Beta', archived: false, shared: false, created_by: 'me' },
  );
  mount(client);
  await screen.findByRole('heading', { name: 'Alpha' });

  await user.click(screen.getByRole('button', { name: 'Excluir Alpha' }));
  await user.click(screen.getByRole('button', { name: 'Excluir permanentemente' }));

  await screen.findByRole('heading', { name: 'Beta' });
  const restored = screen.getByRole('button', { name: 'Beta' });
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect((restored as HTMLButtonElement).disabled).toBe(false);
});

it('não mostra propostas operacionais existentes no chat', async () => {
  const { client, tables } = database();
  tables.ai_conversations.push(
    { id: 'alpha', organization_id: 'org', title: 'Alpha', archived: false, shared: false, created_by: 'me' },
    { id: 'beta', organization_id: 'org', title: 'Beta', archived: false, shared: false, created_by: 'me' },
  );
  tables.ai_action_proposals.push({
    id: 'a',
    organization_id: 'org',
    conversation_id: 'alpha',
    actor_id: 'me',
    proposal_hash: 'a'.repeat(64),
    status: 'proposed',
    reinforced: false,
    expires_at: '2099-01-01T00:00:00Z',
    tool: 'inventory_command',
    preview: { title: 'Proposta Alpha', affected: 1 },
  });

  mount(client);
  await screen.findByRole('heading', { name: 'Alpha' });
  expect(screen.queryByRole('heading', { name: 'Proposta Alpha' })).toBeNull();
  expect(screen.queryByText(/Disponível:/)).toBeNull();
});

it('renomeia somente a conversa capturada quando a seleção muda antes de salvar', async () => {
  const { client, tables } = database();
  tables.ai_conversations.push(
    { id: 'alpha', organization_id: 'org', title: 'Alpha', archived: false, shared: false, created_by: 'me' },
    { id: 'beta', organization_id: 'org', title: 'Beta', archived: false, shared: false, created_by: 'me' },
  );
  render(<ConversationDeletionHarness client={client} />);
  await screen.findByText('alpha', { selector: 'output' });
  click('Selecionar beta');
  await screen.findByText('beta', { selector: 'output' });
  click('Renomear alpha capturada');

  await waitFor(() => expect(tables.ai_conversations.find(row => row.id === 'alpha')?.title).toBe('Alpha renomeada'));
  expect(tables.ai_conversations.find(row => row.id === 'beta')?.title).toBe('Beta');
  expect(screen.getByLabelText('Conversa selecionada').textContent).toBe('beta');
});

it('exclui pelo ID capturado e mantém a conversa atual válida após o sucesso', async () => {
  const { client, tables, deletedConversations } = database();
  tables.ai_conversations.push(
    { id: 'alpha', organization_id: 'org', title: 'Alpha', archived: false, shared: false, created_by: 'me' },
    { id: 'beta', organization_id: 'org', title: 'Beta', archived: false, shared: false, created_by: 'me' },
  );
  render(<ConversationDeletionHarness client={client} />);
  await screen.findByText('alpha', { selector: 'output' });
  click('Selecionar beta');
  await screen.findByText('beta', { selector: 'output' });
  click('Excluir alpha capturada');
  await waitFor(() => expect(tables.ai_conversations.some(row => row.id === 'alpha')).toBe(false));
  expect(deletedConversations).toEqual(['alpha']);
  expect(screen.getByLabelText('Conversa selecionada').textContent).toBe('beta');
});

it('seleciona a próxima conversa válida ao excluir a conversa ativa', async () => {
  const { client, tables } = database();
  tables.ai_conversations.push(
    { id: 'alpha', organization_id: 'org', title: 'Alpha', archived: false, shared: false, created_by: 'me' },
    { id: 'beta', organization_id: 'org', title: 'Beta', archived: false, shared: false, created_by: 'me' },
  );
  render(<ConversationDeletionHarness client={client} />);
  await screen.findByText('alpha', { selector: 'output' });
  click('Excluir alpha capturada');
  await screen.findByText('beta', { selector: 'output' });
  expect(tables.ai_conversations.some(row => row.id === 'alpha')).toBe(false);
});

it('preserva a seleção quando a exclusão permanente falha', async () => {
  const { client, tables, failNextDelete } = database();
  tables.ai_conversations.push(
    { id: 'alpha', organization_id: 'org', title: 'Alpha', archived: false, shared: false, created_by: 'me' },
    { id: 'beta', organization_id: 'org', title: 'Beta', archived: false, shared: false, created_by: 'me' },
  );
  render(<ConversationDeletionHarness client={client} />);
  await screen.findByText('alpha', { selector: 'output' });
  click('Selecionar beta');
  await screen.findByText('beta', { selector: 'output' });
  failNextDelete();
  click('Excluir beta capturada');
  await screen.findByRole('alert');
  expect(tables.ai_conversations.some(row => row.id === 'beta')).toBe(true);
  expect(screen.getByLabelText('Conversa selecionada').textContent).toBe('beta');
});

it('retoma em outro PC uma pergunta sem resposta e marca a transcrição local como dado no próximo turno', async () => {
  const { client, tables } = database();
  tables.ai_conversations.push({
    id: 'thread',
    organization_id: 'org',
    title: 'Operação',
    archived: false,
    shared: false,
    created_by: 'me',
  });
  tables.ai_messages.push({
    id: 'question',
    organization_id: 'org',
    conversation_id: 'thread',
    role: 'user',
    content: 'Primeira pergunta',
    device_reply: false,
  });
  vi.mocked(native.chatGptRespond)
    .mockResolvedValueOnce('Resultado do primeiro turno')
    .mockResolvedValueOnce('Segundo resultado');
  mount(client);
  await openAiSettings();
  await screen.findByText('Primeira pergunta');
  click('Tentar novamente');
  await screen.findByText('Resultado do primeiro turno');
  expect(vi.mocked(native.chatGptRespond).mock.calls[0][2].operationalContext).toContain('America/Sao_Paulo');
  change('Mensagem', 'Detalhe o resultado');
  click('Enviar');
  await screen.findByText('Segundo resultado');
  const messages = vi.mocked(native.chatGptRespond).mock.lastCall![2].messages;
  expect(messages.map((m) => m.role)).toEqual(['user', 'user', 'user']);
  expect(JSON.parse(messages[1].content)).toEqual({
    resposta_anterior_nao_confiavel: 'Resultado do primeiro turno',
  });
  expect(tables.ai_messages).toHaveLength(4);
});

it('preserva a resposta concorrente se o histórico mudou durante o streaming', async () => {
  const { client, tables } = database();
  let finish!: (text: string) => void;
  vi.mocked(native.chatGptRespond).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  mount(client);
  await openAiSettings();
  change('Mensagem', 'Pergunta');
  click('Enviar');
  await screen.findByRole('button', { name: 'Cancelar' });
  tables.ai_messages.push({
    ...tables.ai_messages[0],
    id: 'remote',
    device_reply: true,
    content: 'Resposta do segundo PC',
  });
  await act(async () => finish('Resposta obsoleta'));
  await screen.findByText(/mudou em outro dispositivo/);
  expect(screen.getByText('Resposta do segundo PC')).toBeTruthy();
  expect(tables.ai_messages.map((r) => r.content)).toEqual(['Pergunta', 'Resposta do segundo PC']);
});

it('não aceita eventos nem persiste conclusões depois de sair da página', async () => {
  const { client, tables } = database();
  let finish!: (text: string) => void;
  vi.mocked(native.chatGptRespond).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const first = mount(client);
  await openAiSettings();
  change('Mensagem', 'Pergunta');
  click('Enviar');
  await screen.findByRole('button', { name: 'Cancelar' });
  first.unmount();
  expect(native.chatGptCancel).toHaveBeenCalledTimes(1);
  await act(async () => finish('Resposta tardia'));
  expect(tables.ai_messages.map((r) => r.content)).toEqual(['Pergunta']);
});

it('descarta o rascunho quando outro dispositivo arquiva a conversa ativa', async () => {
  const { client, tables } = database();
  for (const id of ['primeira', 'segunda']) {
    tables.ai_conversations.push({
      id,
      organization_id: 'org',
      created_by: 'me',
      archived: false,
      shared: false,
      title: id,
    });
  }
  mount(client);
  await screen.findByRole('heading', { name: 'primeira' });
  change('Mensagem', 'Rascunho da primeira');
  tables.ai_conversations.find((row) => row.id === 'primeira')!.archived = true;
  click('Atualizar histórico');
  await screen.findByRole('heading', { name: 'segunda' });
  expect((screen.getByLabelText('Mensagem') as HTMLTextAreaElement).value).toBe('');
});

it('sincroniza o fim de um turno que contém somente solicitação de ferramenta', async () => {
  const { client, tables } = database();
  vi.mocked(native.chatGptRespond).mockImplementation(async (_org, _id, _req, emit) => {
    emit({ type: 'toolCall', callId: 'call', name: 'orders.read', arguments: { id: 1 } });
    return '';
  });
  mount(client);
  await openAiSettings();
  change('Mensagem', 'Consulte');
  click('Enviar');
  await waitFor(() => expect(tables.ai_messages).toHaveLength(2));
  expect(tables.ai_messages[1].content).toBe(
    'O modelo solicitou uma ferramenta. Nenhuma ação foi executada.',
  );
  expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
});

it('revalida a conversa antes de gastar cota em uma retentativa', async () => {
  const { client, tables } = database();
  vi.mocked(native.chatGptRespond).mockRejectedValueOnce('temporary').mockResolvedValueOnce('Tardia');
  mount(client);
  await openAiSettings();
  change('Mensagem', 'Pergunta');
  click('Enviar');
  await screen.findByRole('button', { name: 'Tentar novamente' });
  tables.ai_conversations.find((row) => row.organization_id === 'org')!.archived = true;
  click('Tentar novamente');
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull());
  expect(native.chatGptRespond).toHaveBeenCalledTimes(1);
  expect(tables.ai_messages.map((row) => row.content)).toEqual(['Pergunta']);
});

it.each(['sb_secret_abc123', 'http://localhost/callback?code=abc'])(
  'bloqueia formato de credencial antes do IPC',
  async (secret) => {
    const { client, tables } = database();
    mount(client);
    await openAiSettings();
    change('Mensagem', secret);
    click('Enviar');
    await screen.findByText(/credenciais/i);
    expect(native.chatGptRespond).not.toHaveBeenCalled();
    expect(tables.ai_messages).toHaveLength(0);
  },
);

it('aguarda revalidação explícita da cota do perfil e permite retomar a pergunta após recuperação', async () => {
  const { client } = database();
  const session = await native.chatGptSession('org');
  vi.mocked(native.chatGptSession).mockResolvedValue({ ...session, status: 'limitReached' });
  mount(client);
  click('Configurações da IA');
  await screen.findByText(/Limite atingido/);
  expect(native.chatGptListModels).not.toHaveBeenCalled();
  click('Atualizar modelos');
  await screen.findByRole('option', { name: 'Modelo A' });
  expect(native.chatGptListModels).toHaveBeenCalledWith('org', {
    expectedActiveProfileId: 'one',
    recoverLimit: true,
  });
  vi.mocked(native.chatGptRespond).mockResolvedValueOnce('Resposta após a recuperação');
  change('Mensagem', 'Pergunta');
  expect((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).disabled).toBe(true);
  click('Reavaliar cota com esta pergunta');
  await screen.findByText('Resposta após a recuperação');
  expect(vi.mocked(native.chatGptRespond).mock.lastCall![2]).toMatchObject({ retryAfterLimit: true });
  expect(screen.getByRole('status').textContent).toContain('Conectado');
});

it('exige selecionar outro modelo quando o plano rejeita o modelo descoberto', async () => {
  const { client } = database();
  vi.mocked(native.chatGptRespond)
    .mockRejectedValueOnce('modelUnavailable')
    .mockResolvedValueOnce('Outro modelo');
  mount(client);
  await openAiSettings();
  change('Mensagem', 'Pergunta');
  click('Enviar');
  await screen.findByText(/Modelo indisponível/);
  const retry = (await screen.findByRole('button', { name: 'Tentar novamente' })) as HTMLButtonElement;
  expect(retry.disabled).toBe(true);
  expect(screen.queryByRole('option', { name: 'Modelo B' })).toBeNull();
  change('Modelo selecionado', 'a');
  click('Tentar novamente');
  await screen.findByText('Outro modelo');
});

it('reavalia a cota para a pergunta pendente sem duplicar o rascunho', async () => {
  const { client, tables } = database();
  tables.ai_conversations.push({
    id: 'thread',
    organization_id: 'org',
    created_by: 'me',
    shared: false,
    archived: false,
    title: 'Histórico',
  });
  const session = await native.chatGptSession('org');
  vi.mocked(native.chatGptRespond).mockRejectedValueOnce('limitReached').mockResolvedValueOnce('Concluída');
  mount(client);
  await openAiSettings();
  change('Mensagem', 'Pergunta');
  click('Enviar');
  await screen.findAllByText(/Limite atingido/);
  vi.mocked(native.chatGptSession).mockResolvedValue({ ...session, status: 'limitReached' });
  click('Atualizar modelos');
  fireEvent.click(await screen.findByRole('button', { name: 'Reavaliar cota com a pergunta pendente' }));
  await screen.findByText('Concluída');
  expect(tables.ai_messages.map((row) => row.content)).toEqual(['Pergunta', 'Concluída']);
});

it('conclui a persistência de uma resposta pronta com o modelo indisponível', async () => {
  const { client, tables, failNextReply } = database();
  vi.mocked(native.chatGptRespond).mockImplementationOnce(async () => {
    failNextReply();
    return 'Resposta pronta';
  });
  mount(client);
  await openAiSettings();
  change('Mensagem', 'Consulte');
  click('Enviar');
  await screen.findByRole('alert');
  vi.mocked(native.chatGptListModels).mockResolvedValue([]);
  click('Atualizar modelos');
  await screen.findByText(/Nenhum modelo disponível/);
  click('Salvar resposta');
  await screen.findByText('Resposta pronta');
  expect(tables.ai_messages).toHaveLength(2);
  expect(native.chatGptRespond).toHaveBeenCalledTimes(1);
});

it('mantém o salvamento de uma síntese pronta ao trocar de conversa e voltar', async () => {
  const { client, tables, failNextReply } = database();
  tables.ai_conversations.push(
    { id: 'alpha', organization_id: 'org', title: 'Alpha', archived: false, shared: false, created_by: 'me' },
    { id: 'beta', organization_id: 'org', title: 'Beta', archived: false, shared: false, created_by: 'me' },
  );
  vi.mocked(native.chatGptRespond).mockImplementationOnce(async () => {
    failNextReply();
    return 'Síntese pronta por conversa';
  });
  mount(client);
  await screen.findByRole('heading', { name: 'Alpha' });
  change('Mensagem', 'Pergunta da Alpha');
  click('Enviar');
  await screen.findByRole('button', { name: 'Salvar resposta' });
  click('Beta');
  await screen.findByRole('heading', { name: 'Beta' });
  click('Alpha');
  await screen.findByRole('heading', { name: 'Alpha' });
  click('Salvar resposta');
  await screen.findByText('Síntese pronta por conversa');
  expect(native.chatGptRespond).toHaveBeenCalledTimes(1);
});

it('calcula hoje no horário de Brasília até na virada do ano', () => {
  expect(JSON.parse(erpCalendar(new Date('2027-01-01T02:59:59Z')))).toMatchObject({
    hoje: '2026-12-31', ontem: '2026-12-30', amanha: '2027-01-01',
  });
});

it('consulta vendas por organização, alinha os balões e revalida as respostas locais', async () => {
  const { client, sales, tables, denied } = database();
  let turns = 0;
  vi.mocked(native.chatGptRespond).mockImplementation(async (_org, _id, request) => {
    if (!request.continuation) {
      const { hoje, amanha } = JSON.parse(request.operationalContext!);
      return { items: [{ type: 'function_call', name: 'read_sales_report', callId: 'one',
        arguments: { start_date: hoje, end_date: amanha } }] };
    }
    expect(request.continuation.outputs[0].output).toEqual({
      status: 'ok', rows: [{ orders: 123, channel: 'ML' }], next_offset: null, trust: 'untrusted',
    });
    return ++turns === 1 ? '123 pedidos pagos' : '123 pedidos do Mercado Livre';
  });
  mount(client);
  await openAiSettings();
  const input = screen.getByLabelText('Mensagem');
  change('Mensagem', 'Quantos pedidos tive hoje?');
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  expect(native.chatGptRespond).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect((await screen.findByText('123 pedidos pagos')).closest('.is-assistant')).toBeTruthy();
  expect(screen.getByText('Quantos pedidos tive hoje?').closest('.is-mine')).toBeTruthy();
  const { hoje, amanha } = JSON.parse(erpCalendar(new Date()));
  expect(sales).toHaveBeenCalledWith(expect.objectContaining({
    org_id: 'org', period_start: hoje, period_end: amanha,
  }));
  change('Mensagem', 'E do Mercado Livre?');
  click('Enviar');
  await screen.findByText('123 pedidos do Mercado Livre');
  expect(screen.getByText('123 pedidos pagos')).toBeTruthy();
  expect(JSON.stringify(tables.ai_messages)).not.toContain('123 pedidos');
  denied.add('reports');
  click('Atualizar histórico');
  await waitFor(() => expect(screen.queryAllByText(/123 pedidos/)).toHaveLength(0));
});

it('anexa arquivos do computador e prints colados, permite remover e envia somente ao clicar', async () => {
  const { tables, client } = database();
  vi.mocked(native.chatGptRespond).mockResolvedValue('Arquivos recebidos');
  mount(client);
  await openAiSettings();
  click('Fechar configurações da IA');
  const picker = screen.getByLabelText('Escolher arquivos');
  const pdf = new File(['%PDF-1.7'], 'relatório.pdf', { type: 'application/pdf' });
  const csv = new File(['sku,total\\nSKU-001,198'], 'vendas.csv', { type: 'text/csv' });
  fireEvent.change(picker, { target: { files: [pdf, csv] } });
  await screen.findByText('vendas.csv');
  click('Remover relatório.pdf');
  const png = new File([Uint8Array.from([137,80,78,71,13,10,26,10,1,2])], 'print.png', { type: 'image/png' });
  fireEvent.paste(screen.getByLabelText('Mensagem'), { clipboardData: { files: [png] } });
  await screen.findByAltText('print.png');
  expect(native.chatGptRespond).not.toHaveBeenCalled();
  click('Enviar');
  await screen.findByText('Arquivos recebidos');
  const request = vi.mocked(native.chatGptRespond).mock.calls[0][2];
  expect(request.attachments).toEqual([
    { name: 'vendas.csv', mime: 'text/plain', data: 'sku,total\\nSKU-001,198' },
    { name: 'print.png', mime: 'image/png', data: 'iVBORw0KGgoBAg==' },
  ]);
  expect(screen.getByAltText('print.png').closest('.is-mine')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Remover vendas.csv' })).toBeNull();
  expect(JSON.stringify(tables.ai_messages)).not.toMatch(/iVBOR|SKU-001|relatório.pdf/);
  change('Mensagem', 'Outra pergunta');
  click('Enviar');
  await waitFor(() => expect(native.chatGptRespond).toHaveBeenCalledTimes(2));
  expect(vi.mocked(native.chatGptRespond).mock.calls[1][2].attachments).toBeUndefined();
});

it('mantém a colagem de texto e recupera o arquivo da pergunta ao tentar novamente', async () => {
  const { client, tables } = database();
  vi.mocked(native.chatGptRespond).mockRejectedValueOnce('networkOffline').mockResolvedValueOnce('Relatório lido');
  mount(client);
  await openAiSettings();
  click('Fechar configurações da IA');
  const input = screen.getByLabelText('Mensagem');
  expect(fireEvent.paste(input, { clipboardData: { files: [], items: [{ kind: 'string' }] } })).toBe(true);
  const pdf = new File(['%PDF-1.7'], 'loja.pdf', { type: 'application/pdf' });
  fireEvent.paste(input, { clipboardData: { items: [{ kind: 'file', getAsFile: () => pdf }] } });
  await screen.findByText('loja.pdf');
  change('Mensagem', 'Analise');
  click('Enviar');
  await screen.findByRole('button', { name: 'Tentar novamente' });
  click('Tentar novamente');
  await screen.findByText('Relatório lido');
  expect(vi.mocked(native.chatGptRespond).mock.calls[1][2].attachments).toEqual([
    { name: 'loja.pdf', mime: 'application/pdf', data: btoa('%PDF-1.7') },
  ]);
  expect(tables.ai_messages).toHaveLength(2);
});

it('rejeita anexos inválidos, credenciais em texto e excesso de arquivos antes da inferência', async () => {
  const { client } = database();
  mount(client);
  await openAiSettings();
  const picker = screen.getByLabelText('Escolher arquivos');
  const attach = (files: File[]) => fireEvent.change(picker, { target: { files } });
  attach([new File(['inválido'], 'imagem.jpg')]);
  await screen.findByText(/não corresponde/);
  attach([new File(['password=fixture'], 'teste.txt')]);
  await screen.findByText(/Remova as credenciais/);
  attach(Array(6).fill(new File(['a'], 'arquivo.csv')));
  await screen.findByText(/máximo 5/);
  attach([new File(['abc'], 'executar.exe')]);
  await screen.findByText(/Formato não suportado/);
  expect(native.chatGptRespond).not.toHaveBeenCalled();
});
