import { beforeEach, expect, it, vi } from 'vitest';
import { chatGptRespond, chatGptDisconnect, chatGptListModels, chatGptSession, chatGptSignIn, observeChatGptAppSession, lockChatGptAppSession } from './chatgpt';

const { invoke, opened } = vi.hoisted(() => ({ invoke: vi.fn(), opened: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true, Channel: class { constructor() { opened(); } } }));

const organizationId = 'organization-fixture';

beforeEach(() => { invoke.mockReset().mockResolvedValue(undefined); });

it.each([chatGptSession, chatGptSignIn, chatGptDisconnect, chatGptListModels])(
  'bloqueia o comando antes do IPC quando o aplicativo está desconectado',
  async command => {
    await expect(command(organizationId)).rejects.toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
  },
);

it('envia prova para cada comando e descarta resultado iniciado antes de sair', async () => {
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_fixture');
  const session = { access_token: 'test-session', user: { id: 'user' } };
  observeChatGptAppSession('SIGNED_IN', session);
  for (const command of [chatGptSession, chatGptSignIn, chatGptDisconnect, chatGptListModels]) {
    await command(organizationId);
    expect(invoke.mock.lastCall?.[1]).toMatchObject({
      organizationId,
      proof: { accessToken: 'test-session', publishableKey: 'sb_publishable_fixture' },
    });
  }
  let finish!: () => void;
  invoke.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const pending = chatGptSession(organizationId);
  const logout = lockChatGptAppSession();
  observeChatGptAppSession('TOKEN_REFRESHED', session);
  observeChatGptAppSession('SIGNED_IN', session);
  await expect(chatGptSession(organizationId)).rejects.toThrow();
  expect(invoke.mock.lastCall).toEqual(['app_session_signed_out', { accessToken: 'test-session' }]);
  finish();
  await expect(pending).rejects.toThrow();
  await logout;
  vi.unstubAllEnvs();
});

it('reserva a prova renovada em recuperação para o logout', async () => {
  observeChatGptAppSession('SIGNED_OUT', null);
  const recovery = { access_token: 'synthetic-recovery', user: { id: 'user' } };
  observeChatGptAppSession('PASSWORD_RECOVERY', recovery);
  await expect(chatGptSession(organizationId)).rejects.toThrow();
  const refreshed = { ...recovery, access_token: 'synthetic-refreshed' };
  observeChatGptAppSession('TOKEN_REFRESHED', refreshed);
  await expect(chatGptSession(organizationId)).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
  await lockChatGptAppSession();
  expect(invoke.mock.lastCall).toEqual(['app_session_signed_out', { accessToken: refreshed.access_token }]);
  observeChatGptAppSession('SIGNED_OUT', null);
});

it('abre o canal apenas com sessão válida e descarta eventos após logout', async () => {
  const request = { expectedActiveProfileId: 'one', model: 'eligible', messages: [{role: 'user' as const, content: 'Resumo'}] };
  const receive = vi.fn();
  observeChatGptAppSession('SIGNED_OUT', null);
  opened.mockClear();
  await expect(chatGptRespond(organizationId, 'turn', request, receive)).rejects.toThrow();
  expect(opened).not.toHaveBeenCalled();

  observeChatGptAppSession('SIGNED_IN', {access_token: 'fixture-app', user: {id: 'user'}});
  let finish!: () => void;
  invoke.mockImplementationOnce(() => new Promise<void>(resolve => {finish=resolve;}));
  const result = chatGptRespond(organizationId, 'turn', request, receive);
  const [command, args] = invoke.mock.lastCall!;
  expect(command).toBe('chatgpt_respond');
  expect(args).toMatchObject({organizationId, requestId:'turn', request, proof:{accessToken:'fixture-app'}});
  args.events.onmessage({type:'text',delta:'Primeiro'});
  await lockChatGptAppSession();
  args.events.onmessage({type:'text',delta:'Depois de sair'});
  finish();
  await expect(result).rejects.toThrow();
  expect(receive).toHaveBeenCalledTimes(1);
  observeChatGptAppSession('SIGNED_OUT', null);
});
