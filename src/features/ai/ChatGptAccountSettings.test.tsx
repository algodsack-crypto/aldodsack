import { createClient } from '@supabase/supabase-js';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { observeChatGptAppSession, type ChatGptSessionSummary } from '../../lib/chatgpt';
import { OrganizationProvider } from '../organizations/OrganizationScope';
import SettingsPage from '../settings/SettingsPage';

const { invoke, isTauri } = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri }));

const userId = 'editor';
const organizationId = 'store-a';
const ana = { id: 'profile-a', email: 'ana@example.test', workspace: 'Loja A' };
const bia = { id: 'profile-b', email: 'bia@example.test', workspace: 'Loja B' };
const disconnected: ChatGptSessionSummary = {
  status: 'disconnected', email: null, workspace: null, activeProfileId: null,
  profiles: [], planUsageEnabled: false, remoteRevocationConfirmed: null,
};
const connected: ChatGptSessionSummary = {
  ...disconnected, status: 'connected', email: ana.email, workspace: ana.workspace,
  activeProfileId: ana.id, profiles: [ana, bia], planUsageEnabled: true,
};
const models = [
  { slug: 'model-a', displayName: 'Modelo A' },
  { slug: 'model-b', displayName: 'Modelo B' },
];

beforeEach(() => {
  isTauri.mockReturnValue(true);
  observeChatGptAppSession('SIGNED_IN', { access_token: 'synthetic-proof', user: { id: userId } });
});

afterEach(() => {
  cleanup();
  observeChatGptAppSession('SIGNED_OUT', null);
  vi.resetAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function setSession(summary: ChatGptSessionSummary) {
  invoke.mockImplementation(async (command: string) => {
    if (command === 'chatgpt_session') return summary;
    if (command === 'chatgpt_list_models') return models;
    throw new Error(`Comando inesperado: ${command}`);
  });
}

function openSettings(role: 'operator' | 'viewer' = 'operator', stored: string | null = null, preferencesUnavailable = false) {
  const requests = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/ai_model_preferences')) {
      if (preferencesUnavailable) return Response.json({ message: 'fixture de falha de leitura' }, { status: 403 });
      if (init?.method === 'POST') return new Response(null, { status: 201 });
      return Response.json(stored ? [{ preferred_model: stored }] : []);
    }
    return Response.json({ message: 'fixture de configurações administrativas indisponível' }, { status: 403 });
  });
  const client = createClient('https://supabase.example.test', 'sb_publishable_fixture', {
    accessToken: async () => 'synthetic-proof',
    global: { fetch: requests },
  });
  const loadAccess = async () => [{ id: organizationId, name: 'Loja A', role }];
  const screenState = render(<OrganizationProvider userId={userId} loadAccess={loadAccess}>
    <SettingsPage userId={userId} role={role} client={client} />
  </OrganizationProvider>);
  return { requests, ...screenState };
}

function account() {
  return within(screen.getByRole('region', { name: 'Conta ChatGPT/Codex' }));
}

it('abre a autorização oficial, anuncia enquanto aguarda e descobre modelos ao conectar', async () => {
  const login = deferred<ChatGptSessionSummary>();
  setSession(disconnected);
  invoke.mockImplementationOnce(async () => disconnected).mockImplementationOnce(() => login.promise);
  openSettings();

  const button = await screen.findByRole('button', { name: 'Continuar com ChatGPT' });
  expect(account().getByRole('status').textContent).toContain('Não conectado');
  await userEvent.click(button);
  expect(account().getByRole('status').textContent).toContain('Conectando');
  expect(account().getByText(/conclua a autorização no navegador/i)).toBeTruthy();
  expect(invoke.mock.lastCall).toEqual(['chatgpt_sign_in', { organizationId, proof: expect.anything() }]);

  await act(() => login.resolve(connected));
  expect(await account().findByRole('option', { name: 'Modelo B' })).toBeTruthy();
  expect(account().getByRole('status').textContent).toContain('Conectado');
  expect(account().getByText(ana.email)).toBeTruthy();
  expect(account().getByText(ana.workspace)).toBeTruthy();
  expect(account().getByText('Habilitado')).toBeTruthy();
  expect(account().getByRole('link', { name: 'Gerenciar uso' }).getAttribute('href'))
    .toBe('https://chatgpt.com/codex/settings/usage');
});

it.each([
  ['planUsageDenied', 'Uso do plano não autorizado', true],
  ['reconnectRequired', 'Reconexão necessária', false],
  ['limitReached', 'Limite atingido', false],
] as const)('anuncia %s e aplica as opções de reconexão do backend', async (status, label, consent) => {
  setSession({ ...connected, status, planUsageEnabled: false });
  openSettings();

  const reconnect = await screen.findByRole('button', { name: 'Reconectar' });
  expect(account().getByRole('status').textContent).toContain(label);
  await userEvent.click(reconnect);
  expect(invoke).toHaveBeenCalledWith('chatgpt_sign_in', {
    profileId: ana.id, consent, organizationId, proof: expect.anything(),
  });
});

it('troca para um perfil salvo ou autoriza outra conta e redescobre seu catálogo', async () => {
  const switched = { ...connected, email: bia.email, workspace: bia.workspace, activeProfileId: bia.id };
  invoke.mockImplementation(async (command: string, args) => {
    if (command === 'chatgpt_session') return connected;
    if (command === 'chatgpt_sign_in') return args.newAccount ? connected : switched;
    return invoke.mock.calls.some(call => call[0] === 'chatgpt_sign_in')
      ? [{ slug: 'model-c', displayName: 'Modelo C' }] : models;
  });
  openSettings('operator', 'model-a');
  await screen.findByRole('option', { name: 'Modelo A' });
  await userEvent.selectOptions(account().getByLabelText('Conta para trocar'), bia.id);
  await userEvent.click(account().getByRole('button', { name: 'Trocar conta' }));

  expect(invoke).toHaveBeenCalledWith('chatgpt_sign_in', { profileId: bia.id, organizationId, proof: expect.anything() });
  expect(await account().findByRole('option', { name: 'Modelo C' })).toBeTruthy();
  expect(account().queryByRole('option', { name: 'Modelo A' })).toBeNull();
  expect(account().getByText(/modelo preferido.*indisponível/i)).toBeTruthy();
  await userEvent.click(account().getByRole('button', { name: 'Trocar conta' }));
  expect(invoke).toHaveBeenCalledWith('chatgpt_sign_in', { newAccount: true, organizationId, proof: expect.anything() });
});

it('desconecta o perfil e anuncia quando a revogação remota fica sem confirmação', async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command === 'chatgpt_session') return connected;
    if (command === 'chatgpt_list_models') return models;
    return { ...connected, status: 'disconnected', planUsageEnabled: false, remoteRevocationConfirmed: false };
  });
  openSettings();
  await screen.findByRole('option', { name: 'Modelo A' });
  await userEvent.click(account().getByRole('button', { name: 'Desconectar' }));

  expect(invoke).toHaveBeenCalledWith('chatgpt_disconnect', { organizationId, proof: expect.anything() });
  expect(await account().findByText(/revogação remota não pôde ser confirmada/i)).toBeTruthy();
  expect(account().getByRole('status').textContent).toContain('Não conectado');
  expect(account().queryByLabelText('Modelo preferido')).toBeNull();
});

it('persiste somente o slug descoberto no escopo do usuário e da organização', async () => {
  setSession(connected);
  const { requests } = openSettings('operator', 'model-a');
  const select = await screen.findByLabelText<HTMLSelectElement>('Modelo preferido');
  await waitFor(() => expect(select.value).toBe('model-a'));
  await userEvent.selectOptions(select, 'model-b');
  await userEvent.click(account().getByRole('button', { name: 'Salvar preferência' }));

  const [read, write] = requests.mock.calls.filter(([input]) => String(input).includes('/ai_model_preferences'));
  expect(new URL(String(read[0])).searchParams.get('organization_id')).toBe(`eq.${organizationId}`);
  expect(new URL(String(read[0])).searchParams.get('user_id')).toBe(`eq.${userId}`);
  expect(JSON.parse(String(write[1]?.body))).toEqual({
    organization_id: organizationId, user_id: userId, preferred_model: 'model-b',
  });
  await waitFor(() => expect(account().getByRole('status').textContent).toContain('Preferência salva'));
});

it('permite ao visualizador consultar conta e modelos sem ações de edição', async () => {
  setSession(connected);
  openSettings('viewer', 'model-a');
  expect(await screen.findByText('Modelo B')).toBeTruthy();
  expect(account().getByRole('status').textContent).toContain('Conectado');
  expect(account().queryByRole('button', { name: /continuar|reconectar|trocar|desconectar|salvar/i })).toBeNull();
  expect(invoke.mock.calls.map(([command]) => command)).toEqual(['chatgpt_session', 'chatgpt_list_models']);
});

it('sanitiza falhas inesperadas e permite tentar a descoberta novamente', async () => {
  invoke.mockResolvedValueOnce(connected).mockRejectedValueOnce('detalhe-bruto-da-autorização')
    .mockResolvedValueOnce(models);
  openSettings();
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(account().getByRole('alert').textContent).toContain('Não foi possível descobrir os modelos.');
  expect(account().queryByText(/detalhe-bruto/)).toBeNull();
  await userEvent.click(account().getByRole('button', { name: 'Atualizar modelos' }));
  expect(await account().findByRole('option', { name: 'Modelo B' })).toBeTruthy();
});

it('explica o uso no desktop sem invocar IPC no navegador', async () => {
  isTauri.mockReturnValue(false);
  openSettings();
  expect(await screen.findByText(/abra o aplicativo desktop/i)).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
});

it('informa o limite devolvido durante a leitura da sessão e permite verificar novamente', async () => {
  setSession(connected);
  invoke.mockRejectedValueOnce('limitReached');
  openSettings();
  expect(await screen.findByText('Limite atingido')).toBeTruthy();
  expect(account().getByRole('link', { name: 'Gerenciar uso' })).toBeTruthy();
  await userEvent.click(account().getByRole('button', { name: 'Tentar novamente' }));
  expect(await account().findByRole('option', { name: 'Modelo A' })).toBeTruthy();
});

it('mantém a conta e o catálogo atuais quando a troca falha antes de conectar', async () => {
  setSession(connected);
  openSettings();
  await screen.findByRole('option', { name: 'Modelo A' });
  invoke.mockRejectedValueOnce('planUsageDenied');
  await userEvent.click(account().getByRole('button', { name: 'Trocar conta' }));

  expect(account().getByRole('alert').textContent).toContain('Uso do plano não autorizado');
  expect(account().getByRole('status').textContent).toContain('Conectado');
  expect(account().getByText(ana.email)).toBeTruthy();
  expect(account().getByRole('option', { name: 'Modelo A' })).toBeTruthy();
});

it('permite limpar a preferência quando o modelo salvo não está mais disponível', async () => {
  setSession(connected);
  const { requests } = openSettings('operator', 'model-unavailable');
  expect(await screen.findByText(/modelo preferido está indisponível/i)).toBeTruthy();
  const save = account().getByRole<HTMLButtonElement>('button', { name: 'Salvar preferência' });
  expect(save.disabled).toBe(false);
  await userEvent.click(save);
  const write = requests.mock.calls.find(([input, init]) =>
    String(input).includes('/ai_model_preferences') && init?.method === 'POST');
  expect(JSON.parse(String(write?.[1]?.body)).preferred_model).toBeNull();
});

it('volta a conectado depois de obter modelos quando a cota é restabelecida', async () => {
  setSession(connected);
  invoke.mockResolvedValueOnce(connected).mockRejectedValueOnce('limitReached');
  openSettings();
  expect(await screen.findByText('Limite atingido')).toBeTruthy();
  await userEvent.click(account().getByRole('button', { name: 'Atualizar modelos' }));
  expect(await account().findByText('Conectado')).toBeTruthy();
  expect(account().getByRole('option', { name: 'Modelo B' })).toBeTruthy();
});

it('volta a consultar o comando de sessão quando a autorização já estava em andamento', async () => {
  setSession(connected);
  invoke.mockResolvedValueOnce({ ...connected, status: 'connecting' });
  openSettings();
  expect(await screen.findByText('Conectando')).toBeTruthy();
  expect(account().queryByRole('button', { name: /reconectar|desconectar|trocar/i })).toBeNull();
  expect(await account().findByText('Conectado', {}, { timeout: 3000 })).toBeTruthy();
  expect(invoke.mock.calls.filter(([command]) => command === 'chatgpt_session')).toHaveLength(2);
});

it('mantém os modelos descobertos legíveis quando a preferência está indisponível', async () => {
  setSession(connected);
  openSettings('operator', null, true);
  expect(await screen.findByText('Não foi possível carregar o modelo preferido.')).toBeTruthy();
  expect(account().getByRole('list').textContent).toContain('Modelo B');
  expect(account().queryByRole('button', { name: 'Salvar preferência' })).toBeNull();
});

it.each([
  ['planUsageDenied', 'Uso do plano não autorizado', true],
  ['reconnectRequired', 'Reconexão necessária', false],
] as const)('oferece Reconectar quando a leitura rejeita com %s', async (status, label, consent) => {
  setSession(connected);
  invoke.mockRejectedValueOnce(status).mockResolvedValueOnce(connected);
  openSettings();

  expect(await screen.findByText(label)).toBeTruthy();
  expect(account().queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
  await userEvent.click(account().getByRole('button', { name: 'Reconectar' }));
  expect(invoke).toHaveBeenCalledWith('chatgpt_sign_in', { organizationId, consent, proof: expect.anything() });
  expect(await account().findByRole('option', { name: 'Modelo A' })).toBeTruthy();
  expect(account().queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
});

it('mostra a sessão que exige reconexão ao visualizador sem oferecer operação ou retentativa', async () => {
  invoke.mockRejectedValueOnce('reconnectRequired');
  openSettings('viewer');

  expect(await screen.findByText('Reconexão necessária')).toBeTruthy();
  expect(account().queryByRole('button', { name: 'Reconectar' })).toBeNull();
  expect(account().queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(1);
});

it('consulta e limpa a preferência antiga quando o catálogo oficial está vazio', async () => {
  invoke.mockResolvedValueOnce(connected).mockResolvedValueOnce([]);
  const { requests } = openSettings('operator', 'model-antigo');

  expect(await screen.findByText('Nenhum modelo disponível para esta conta.')).toBeTruthy();
  expect(await screen.findByText(/modelo preferido está indisponível/i)).toBeTruthy();
  await userEvent.click(account().getByRole('button', { name: 'Salvar preferência' }));
  const write = requests.mock.calls.find(([input, init]) =>
    String(input).includes('/ai_model_preferences') && init?.method === 'POST');
  expect(JSON.parse(String(write?.[1]?.body))).toEqual({
    organization_id: organizationId, user_id: userId, preferred_model: null,
  });
  expect(account().queryByRole('option', { name: 'model-antigo' })).toBeNull();
});

it('mostra a perda de permissão de operação devolvida pelo backend', async () => {
  setSession(connected);
  openSettings();
  await screen.findByRole('option', { name: 'Modelo A' });
  invoke.mockRejectedValueOnce('permissionDenied');
  await userEvent.click(account().getByRole('button', { name: 'Desconectar' }));
  expect(account().getByRole('alert').textContent).toMatch(/papel atual na organização/i);
  expect(account().getByText('Conectado')).toBeTruthy();
});
