import type { ReactNode } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import IntegrationsPage, { AccountList, ProviderCredentialsForm, ShopeeApprovalControl, canAuthorizeProvider,
  canCreateProviderAccount, interpretConnectionStart, providerCallbackUrl } from './IntegrationsPage';

const supabaseMock = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(async () => ({ data: [] as unknown[], error: null })),
  functions: { invoke: vi.fn(async () => ({ data: {}, error: null })) },
}));

vi.mock('../../lib/supabase', () => ({ supabase: supabaseMock }));
vi.mock('../organizations/OrganizationScope', () => ({
  default: ({ children }: { children: (organizationId: string) => ReactNode }) => children('org'),
}));

afterEach(cleanup);

test('apresenta os cinco estados sem expor campos internos', () => {
  const accounts = ['disconnected','pending','connected','expired','error'].map(status => ({
    status, id: status, channel: 'ML', name: 'Loja', token_ref: 'private-fixture',
  }));
  const { container } = render(<AccountList accounts={accounts} />);
  expect(screen.getByRole('region',{name:'Contas conectadas'})).toBeTruthy();
  for (const label of ['Desconectada','Pendente','Conectada','Expirada','Erro']) {
    expect(screen.getByText(label)).toBeTruthy();
  }
  expect(container.innerHTML).not.toContain('private-fixture');
});

test('permite iniciar a conexão somente para uma conta Mercado Livre desconectada', async () => {
  const connect = vi.fn();
  render(<AccountList accounts={[
    { status: 'disconnected', id: 'ml', channel: 'ML', name: 'Loja ML', configurationStatus: 'configured' },
    { status: 'disconnected', id: 'shopee', channel: 'Shopee', name: 'Loja Shopee' },
  ]} onConnect={connect} />);
  await userEvent.click(screen.getByRole('button', { name: 'Conectar Mercado Livre' }));
  expect(connect).toHaveBeenCalledWith(expect.objectContaining({ id: 'ml' }));
  expect((screen.getByRole('button', { name: 'Conectar Shopee' }) as HTMLButtonElement).disabled).toBe(true);
});

test('Mercado Pago mostra capacidades e bloqueia conexão sem configuração', async () => {
  render(<AccountList accounts={[{
    status: 'disconnected', id: 'mp', channel: 'MP', name: 'Financeiro',
    configurationStatus: 'unconfigured', payment_read_enabled: false, refund_read_enabled: false,
  }]} onConnect={vi.fn()} onDisconnect={vi.fn()} />);
  expect(screen.getByText('Pagamentos: desativado')).toBeTruthy();
  expect(screen.getByText('Reembolsos: desativado')).toBeTruthy();
  expect(screen.getByText('Configure o Client ID e o Client Secret do Mercado Pago acima.')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Conectar Mercado Pago' }) as HTMLButtonElement).disabled).toBe(true);
});

test('Mercado Pago conectado permite desconectar sem mostrar segredos', async () => {
  const disconnect = vi.fn();
  const { container } = render(<AccountList accounts={[{
    status: 'connected', id: 'mp', channel: 'MP', name: 'Financeiro',
    configurationStatus: 'configured', payment_read_enabled: true, refund_read_enabled: true,
  }]} onDisconnect={disconnect} />);
  await userEvent.click(screen.getByRole('button', { name: 'Desconectar Mercado Pago' }));
  expect(disconnect).toHaveBeenCalledWith(expect.objectContaining({ id: 'mp' }));
  expect(container.innerHTML).not.toMatch(/access_token|refresh_token|client_secret/);
});

test('reconhece a conexão direta da própria conta Mercado Pago sem exigir URL do navegador', () => {
  expect(interpretConnectionStart({ connected: true })).toEqual({ kind: 'connected' });
  expect(interpretConnectionStart({ url: 'https://provider.test/authorize' }))
    .toEqual({ kind: 'authorize', url: 'https://provider.test/authorize' });
  expect(interpretConnectionStart({})).toEqual({ kind: 'error' });
});

test('Mercado Pago conectado permite vincular a conta de pedidos no fluxo normal', async () => {
  const configure = vi.fn();
  render(<AccountList accounts={[
    { status: 'connected', id: 'mp', channel: 'MP', name: 'Financeiro', configurationStatus: 'configured' },
    { status: 'connected', id: 'ml', channel: 'ML', name: 'Loja principal' },
  ]} onConfigureLink={configure} />);
  await userEvent.selectOptions(screen.getByLabelText('Conta de pedidos para Financeiro'), 'ML:ml');
  await userEvent.click(screen.getByRole('button', { name: 'Vincular pedidos' }));
  expect(configure).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'mp' }), expect.objectContaining({ id: 'ml', channel: 'ML' }),
  );
});

test('mostra diagnóstico, escopos, última sincronização e permite reconectar/desconectar marketplace', async () => {
  const connect = vi.fn(), disconnect = vi.fn();
  render(<AccountList accounts={[{
    status: 'connected', id: 'ml', channel: 'ML', name: 'Loja ML', configurationStatus: 'configured',
    capabilities: ['catalog.read', 'orders.read', 'stock.write'], country: 'BR', contractVersion: 'v2',
    lastSyncedAt: '2026-11-29T12:00:00Z', diagnostic: 'Sincronização saudável',
  }]} onConnect={connect} onDisconnect={disconnect} />);
  expect(screen.getByText('Sincronização saudável')).toBeTruthy();
  expect(screen.getByText(/catalog.read, orders.read, stock.write/)).toBeTruthy();
  expect(screen.getByText(/BR · v2/)).toBeTruthy();
  expect(screen.getByText(/29\/11\/2026/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Reconectar Mercado Livre' }));
  await userEvent.click(screen.getByRole('button', { name: 'Desconectar Mercado Livre' }));
  expect(connect).toHaveBeenCalledTimes(1);
  expect(disconnect).toHaveBeenCalledTimes(1);
});

test('mostra o controle de depósito somente na conta Mercado Livre conectada', () => {
  render(<AccountList organizationId="org" accounts={[
    { status:'connected',id:'ml',channel:'ML',name:'Loja ML',configurationStatus:'configured' },
    { status:'disconnected',id:'ml-off',channel:'ML',name:'Loja parada',configurationStatus:'configured' },
  ]} />);
  expect(screen.getAllByRole('heading',{name:'Depósito de estoque'})).toHaveLength(1);
});

test('Shopee remains visibly unavailable until approval and credentials are configured', () => {
  render(<AccountList accounts={[{
    status: 'disconnected', id: 'shopee', channel: 'Shopee', name: 'Loja Shopee',
    configurationStatus: 'unconfigured', capabilities: [], country: 'BR', contractVersion: 'v2',
    diagnostic: 'Aguardando aprovação oficial e credenciais da Shopee',
  }]} onConnect={vi.fn()} />);
  expect(screen.getByText('Aguardando aprovação oficial e credenciais da Shopee')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Conectar Shopee' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/Operações de escrita permanecem desativadas/)).toBeTruthy();
});

test('permite excluir uma conta desconectada e protege uma conta conectada', async () => {
  const remove = vi.fn();
  render(<AccountList accounts={[
    { status: 'disconnected', id: 'old', channel: 'ML', name: 'Conta antiga' },
    { status: 'connected', id: 'active', channel: 'Shopee', name: 'Conta ativa', configurationStatus: 'configured' },
  ]} onDelete={remove} />);
  await userEvent.click(screen.getByRole('button', { name: 'Excluir Conta antiga' }));
  expect(remove).toHaveBeenCalledWith(expect.objectContaining({ id: 'old' }));
  expect((screen.getByRole('button', { name: 'Excluir Conta ativa' }) as HTMLButtonElement).disabled).toBe(true);
});

test('configura credenciais do provedor sem exibir novamente o segredo', async () => {
  const save = vi.fn();
  render(<ProviderCredentialsForm channel="ML" configured={false} onSave={save} />);
  await userEvent.type(screen.getByLabelText('Client ID (ID do aplicativo)'), '123456');
  await userEvent.type(screen.getByLabelText('Client Secret (chave secreta)'), 'segredo-forte');
  await userEvent.click(screen.getByRole('button', { name: 'Salvar credenciais do Mercado Livre' }));
  expect(save).toHaveBeenCalledWith({ publicId:'123456',secret:'segredo-forte' });
  expect(screen.queryByDisplayValue('segredo-forte')).toBeNull();
});

test('usa os nomes oficiais das credenciais de cada provedor', () => {
  const { rerender } = render(<ProviderCredentialsForm channel="MP" configured={false} onSave={vi.fn()} />);
  expect(screen.getByLabelText('Client ID')).toBeTruthy();
  expect(screen.getByLabelText('Client Secret')).toBeTruthy();
  rerender(<ProviderCredentialsForm channel="Shopee" configured={false} onSave={vi.fn()} />);
  expect(screen.getByLabelText('Partner ID')).toBeTruthy();
  expect(screen.getByLabelText('Partner Key')).toBeTruthy();
});

test('avisa que Mercado Livre e Mercado Pago usam aplicações separadas', () => {
  render(<ProviderCredentialsForm channel="MP" configured={false} onSave={vi.fn()} />);
  expect(screen.getByText(/aplicação separada da aplicação do Mercado Livre/i)).toBeTruthy();
});

test('distingue credenciais Shopee salvas de aprovação oficial pendente', () => {
  render(<AccountList accounts={[{
    status: 'disconnected', id: 'shopee', channel: 'Shopee', name: 'Loja Shopee',
    configurationStatus: 'configured', providerApproved: false,
  }]} onConnect={vi.fn()} />);
  expect(screen.getByText('Credenciais salvas. Aguarde a aprovação oficial da aplicação na Shopee.')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Conectar Shopee' }) as HTMLButtonElement).disabled).toBe(true);
});

test('habilita a autorização dos três provedores somente quando cada configuração está pronta', () => {
  render(<AccountList accounts={[
    { status: 'disconnected', id: 'ml', channel: 'ML', name: 'Mercado Livre', configurationStatus: 'configured' },
    { status: 'disconnected', id: 'mp', channel: 'MP', name: 'Mercado Pago', configurationStatus: 'configured' },
    { status: 'disconnected', id: 'shopee', channel: 'Shopee', name: 'Shopee', configurationStatus: 'configured', providerApproved: true },
  ]} onConnect={vi.fn()} />);
  expect((screen.getByRole('button', { name: 'Conectar Mercado Livre' }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole('button', { name: 'Conectar Mercado Pago' }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole('button', { name: 'Conectar Shopee' }) as HTMLButtonElement).disabled).toBe(false);
});

test('separa a aprovação Shopee das credenciais e não solicita o segredo novamente', async () => {
  const save = vi.fn();
  render(<ShopeeApprovalControl configured approved={false} onSave={save} />);
  expect(screen.queryByLabelText('Partner Key')).toBeNull();
  await userEvent.click(screen.getByLabelText('Minha aplicação foi aprovada oficialmente pela Shopee'));
  await userEvent.click(screen.getByRole('button', { name: 'Salvar situação da aprovação' }));
  expect(save).toHaveBeenCalledWith(true);
});

test('permite criar conta com credenciais salvas, mas exige aprovação Shopee apenas para autorizar', () => {
  const pending = { channel: 'Shopee' as const, configured: true, approved: false };
  expect(canCreateProviderAccount(pending)).toBe(true);
  expect(canAuthorizeProvider(pending)).toBe(false);
  expect(canAuthorizeProvider({ ...pending, approved: true })).toBe(true);
});

test('calcula e exibe a URL de retorno antes de salvar credenciais', () => {
  expect(providerCallbackUrl('https://project.supabase.co/', 'ML'))
    .toBe('https://project.supabase.co/functions/v1/mercado-livre-oauth');
  expect(providerCallbackUrl('https://project.supabase.co', 'Shopee'))
    .toBe('https://project.supabase.co/functions/v1/shopee-oauth');
  expect(providerCallbackUrl('https://project.supabase.co', 'MP'))
    .toBe('https://project.supabase.co/functions/v1/mercado-pago-oauth');
});

test('libera o cadastro da conta sem percorrer todo o histórico de sincronização', async () => {
  type PageResult = { data: unknown[] | null; error: unknown };
  type Query = {
    select: () => Query;
    eq: () => Query;
    order: () => Query;
    range: () => Promise<PageResult>;
  };
  const query = (result: Promise<PageResult>): Query => {
    const builder: Query = {
      select: () => builder,
      eq: () => builder,
      order: () => builder,
      range: () => result,
    };
    return builder;
  };
  const neverFinishes = new Promise<PageResult>(() => {});
  supabaseMock.from.mockImplementation((table: string) => table === 'sync_jobs'
    ? query(neverFinishes)
    : query(Promise.resolve({ data: [], error: null })));
  supabaseMock.rpc.mockResolvedValue({
    data: [{ channel: 'MP', configured: true, approved: true,
      redirect_uri: 'https://project.supabase.co/functions/v1/mercado-pago-oauth' }],
    error: null,
  });

  render(<IntegrationsPage />);
  await userEvent.selectOptions(screen.getByLabelText('Provedor'), 'MP');

  await waitFor(() => expect((screen.getByLabelText('Nome da conta') as HTMLInputElement).disabled).toBe(false), {
    timeout: 300,
  });
});
