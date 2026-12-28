import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const download = vi.fn(async (listener?: (event: unknown) => void) => {
  listener?.({ event: 'Started', data: { contentLength: 100 } });
  listener?.({ event: 'Progress', data: { chunkLength: 50 } });
  listener?.({ event: 'Finished' });
});
const install = vi.fn(async () => {});
const relaunch = vi.fn(async () => {});
const getVersion = vi.fn(async () => '0.1.0');
const check = vi.fn();
const getSession = vi.fn(async () => ({ data: { session: { access_token: 'fixture' } } }));
function update() {
  return {
    currentVersion: '0.1.0', version: '0.2.0', body: 'Melhorias', download, install,
    rawJson: { channel: 'stable', minimum_version: '0.1.0', mandatory: false, target: 'windows', arch: 'x86_64' },
    close: vi.fn(async () => {}),
  };
}
vi.mock('@tauri-apps/plugin-updater', () => ({ check }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion }));
const channels = vi.hoisted(() => ({
  subscribe: vi.fn(), remove: vi.fn(async (_subscription: unknown) => 'ok'),
  listeners: new Map<string, () => void>(),
}));
vi.mock('../../lib/supabase', () => ({
  supabase: {
    auth: { getSession },
    channel: (topic: string) => ({
      on(type: string, filter: { event: string }, handler: () => void) {
        if (type === 'broadcast' && filter.event === 'published') channels.listeners.set(topic, handler);
        return { subscribe: () => { channels.subscribe(topic); return { topic }; } };
      },
    }),
    removeChannel: channels.remove,
  },
}));

afterEach(() => { cleanup(); vi.useRealTimers(); });

beforeEach(() => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true });
  localStorage.clear();
  channels.listeners.clear();
  channels.subscribe.mockClear();
  channels.remove.mockClear();
  check.mockReset();
  check.mockImplementation(async () => update());
  download.mockClear();
  install.mockClear();
  relaunch.mockClear();
  getVersion.mockReset();
  getVersion.mockResolvedValue('0.1.0');
});

test('permite adiar uma atualização opcional', async () => {
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  await screen.findByText(/0\.2\.0/);
  await userEvent.click(screen.getByRole('button', { name: 'Lembrar mais tarde' }));
  expect(screen.queryByText(/0\.2\.0/)).toBeNull();
  const deferred = JSON.parse(localStorage.getItem('deferred-update') ?? '{}');
  expect(deferred.version).toBe('0.2.0');
  expect(deferred.remindAfter - Date.now()).toBeGreaterThan(24 * 60 * 60 * 1000 - 1000);
  expect(deferred.remindAfter - Date.now()).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
});

test('usa o aviso compacto da barra lateral e mostra a porcentagem durante o download', async () => {
  let finishDownload = () => {};
  download.mockImplementationOnce(async listener => {
    listener?.({ event: 'Started', data: { contentLength: 100 } });
    listener?.({ event: 'Progress', data: { chunkLength: 50 } });
    await new Promise<void>(resolve => { finishDownload = resolve; });
    listener?.({ event: 'Finished' });
  });
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  const notice = await screen.findByRole('status');
  expect(notice.classList.contains('update-sidebar-notice')).toBe(true);
  await userEvent.click(screen.getByRole('button', { name: 'Baixar atualização' }));
  expect(await screen.findByText('50%')).toBeTruthy();
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe('50');
  finishDownload();
  await screen.findByRole('button', { name: 'Instalar e reiniciar' });
});

test('reexibe a mesma versão opcional quando o adiamento expira', async () => {
  localStorage.setItem('deferred-update', JSON.stringify({ version: '0.2.0', remindAfter: Date.now() - 1 }));
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  expect(await screen.findByRole('button', { name: 'Baixar atualização' })).toBeTruthy();
});

test('reexibe automaticamente a versão adiada após 24 horas sem reiniciar', async () => {
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  await screen.findByRole('button', { name: 'Baixar atualização' });
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-29T12:00:00Z'));
  fireEvent.click(screen.getByRole('button', { name: 'Lembrar mais tarde' }));
  expect(screen.queryByRole('button', { name: 'Baixar atualização' })).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000 - 1); });
  expect(screen.queryByRole('button', { name: 'Baixar atualização' })).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(screen.getByRole('button', { name: 'Baixar atualização' })).toBeTruthy();
  expect(screen.getByText(/0\.2\.0/)).toBeTruthy();
});

test('troca o canal e verifica imediatamente sem reiniciar o aplicativo', async () => {
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  await screen.findByRole('button', { name: 'Baixar atualização' });
  check.mockResolvedValueOnce(null);
  window.dispatchEvent(new CustomEvent('update-channel-change', { detail: 'beta' }));
  await waitFor(() => expect(check).toHaveBeenLastCalledWith(expect.objectContaining({ target: 'windows-beta' })));
  expect(check).toHaveBeenCalledTimes(2);
});

test('mostra progresso, prepara e instala no lugar antes de reiniciar', async () => {
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  const button = await screen.findByRole('button', { name: 'Baixar atualização' });
  expect(screen.getByText(/0\.2\.0/)).toBeTruthy();
  await userEvent.click(button);
  await waitFor(() => expect(download).toHaveBeenCalledOnce());
  expect(screen.getByText(/pronta para instalar/i)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Instalar e reiniciar' }));
  expect(install).toHaveBeenCalledOnce();
  expect(relaunch).toHaveBeenCalledOnce();
});

test('bloqueia uso quando a versão mínima obrigatória não é atendida', async () => {
  check.mockResolvedValueOnce({
    currentVersion: '0.1.0', version: '0.3.0', body: 'Correção crítica', download, install,
    rawJson: { channel: 'stable', minimum_version: '0.2.0', mandatory: false, target: 'windows', arch: 'x86_64' },
  });
  const mandatory = vi.fn();
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner onMandatoryChange={mandatory} />);
  const dialog = await screen.findByRole('dialog', { name: 'Atualização obrigatória' });
  expect(dialog.parentElement?.parentElement).toBe(document.body);
  expect(screen.queryByRole('button', { name: 'Lembrar mais tarde' })).toBeNull();
  await waitFor(() => expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true));
  expect(mandatory).toHaveBeenCalledWith(true);
});

test('falha com segurança quando assinatura ou plataforma são incompatíveis', async () => {
  check.mockResolvedValueOnce({
    currentVersion: '0.1.0', version: '0.2.0', download, install,
    rawJson: { channel: 'stable', minimum_version: '0.1.0', mandatory: false, target: 'linux', arch: 'x86_64' },
  });
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  expect((await screen.findByRole('status')).textContent).toMatch(/incompatível/i);
  expect(download).not.toHaveBeenCalled();
});

test('renova sessão e link ao baixar e ao tentar novamente, instalando apenas o pacote renovado', async () => {
  const notice = { ...update(), download: vi.fn(), install: vi.fn() };
  const expired = {
    ...update(), install: vi.fn(),
    download: vi.fn().mockRejectedValue('Download request failed with status: 403 Forbidden https://example.test/?token=segredo'),
  };
  const fresh = update();
  check.mockResolvedValueOnce(notice).mockResolvedValueOnce(expired).mockResolvedValueOnce(fresh);
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  const button = await screen.findByRole('button', { name: 'Baixar atualização' });
  getSession.mockResolvedValueOnce({ data: { session: { access_token: 'renovado' } } });
  await userEvent.click(button);
  expect(check).toHaveBeenLastCalledWith({ target: 'windows-stable', headers: { Authorization: 'Bearer renovado' }, timeout: 15_000 });
  expect(notice.download).not.toHaveBeenCalled();
  expect(notice.close).toHaveBeenCalledOnce();
  expect(expired.download).toHaveBeenCalledOnce();
  expect(expired.close).toHaveBeenCalledOnce();
  expect(document.body.textContent).toMatch(/link.*expir/i);
  expect(document.body.textContent).not.toMatch(/https|segredo|token|renovado/i);
  expect(screen.queryByRole('button', { name: 'Baixar atualização' })).toBeNull();
  expect(check).toHaveBeenCalledTimes(2);
  await userEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
  expect(check).toHaveBeenCalledTimes(3);
  expect(check).toHaveBeenLastCalledWith(expect.objectContaining({ headers: { Authorization: 'Bearer fixture' } }));
  expect(expired.download).toHaveBeenCalledOnce();
  expect(download).toHaveBeenCalledOnce();
  expect(fresh.close).not.toHaveBeenCalled();
  await userEvent.click(await screen.findByRole('button', { name: 'Instalar e reiniciar' }));
  expect(notice.install).not.toHaveBeenCalled();
  expect(expired.install).not.toHaveBeenCalled();
  expect(install).toHaveBeenCalledOnce();
  expect(relaunch).toHaveBeenCalledOnce();
});

test('falha após Finished ainda impede instalar e reiniciar se a assinatura for inválida', async () => {
  download.mockImplementationOnce(async listener => {
    listener?.({ event: 'Finished' });
    throw new Error('signature verification failed: segredo');
  });
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  await userEvent.click(await screen.findByRole('button', { name: 'Baixar atualização' }));
  expect((await screen.findByRole('status')).textContent).toMatch(/assinatura.*falhou/i);
  expect(document.body.textContent).not.toContain('segredo');
  expect(screen.queryByRole('button', { name: 'Instalar e reiniciar' })).toBeNull();
  expect(install).not.toHaveBeenCalled();
  expect(relaunch).not.toHaveBeenCalled();
});

test.each([
  ['error sending request for url (https://example.test/?signature=segredo)', /conexão/i],
  [new Error('operation timed out: segredo'), /tempo/i],
  ['Download request failed with status: 404 Not Found segredo', /indisponível/i],
  ['erro inesperado segredo', /não foi possível baixar/i],
])('mostra orientação segura para erro de download %s', async (error, message) => {
  download.mockRejectedValueOnce(error);
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  await userEvent.click(await screen.findByRole('button', { name: 'Baixar atualização' }));
  expect(document.body.textContent).toMatch(message);
  expect(document.body.textContent).not.toMatch(/assinatura|segredo|https/i);
  expect(install).not.toHaveBeenCalled();
  expect(relaunch).not.toHaveBeenCalled();
});

test('mantém bloqueio obrigatório sem reutilizar o aviso se a renovação falhar ou for incompatível', async () => {
  const required = update();
  required.rawJson.mandatory = true;
  const incompatible = update();
  incompatible.rawJson.channel = 'beta';
  check.mockResolvedValueOnce(required).mockRejectedValueOnce(new Error('offline segredo'))
    .mockResolvedValueOnce(null).mockResolvedValueOnce(incompatible);
  const mandatory = vi.fn();
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner onMandatoryChange={mandatory} />);
  const button = await screen.findByRole('button', { name: 'Baixar atualização' });
  mandatory.mockClear();
  await userEvent.click(button);
  expect(screen.getByRole('dialog').textContent).toMatch(/conexão/i);
  expect(document.body.textContent).not.toContain('segredo');
  await userEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
  expect(screen.getByRole('dialog').textContent).toMatch(/indisponível/i);
  await userEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
  expect(screen.getByRole('dialog').textContent).toMatch(/incompatível/i);
  expect(incompatible.close).toHaveBeenCalledOnce();
  expect(mandatory).not.toHaveBeenCalledWith(false);
  expect(download).not.toHaveBeenCalled();
});

test.each(['getSession', 'check'])('libera nova tentativa após 15 s com %s pendente e ignora a resposta tardia', async step => {
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  const button = await screen.findByRole('button', { name: 'Baixar atualização' });
  vi.useFakeTimers();
  const late = update();
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  if (step === 'getSession') getSession.mockImplementationOnce(async () => {
    await pending;
    return { data: { session: { access_token: 'antigo' } } };
  });
  else check.mockReturnValueOnce(pending.then(() => late));
  fireEvent.click(button);
  await act(async () => { await vi.advanceTimersByTimeAsync(14_999); });
  expect(screen.getByText(/Verificando/)).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(screen.getByText(/tempo limite/i)).toBeTruthy();
  expect(download).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' })); });
  await act(async () => { finish(); });
  expect(check).toHaveBeenCalledTimes(step === 'check' ? 3 : 2);
  if (step === 'check') expect(late.close).toHaveBeenCalledOnce();
  expect(download).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Instalar e reiniciar' })).toBeTruthy();
});

test('pede novo clique quando a versão muda e aplica a política obrigatória renovada', async () => {
  const newer = update();
  newer.version = '0.3.0';
  newer.rawJson.minimum_version = '0.2.0';
  check.mockResolvedValueOnce(update()).mockResolvedValueOnce(newer);
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  await userEvent.click(await screen.findByRole('button', { name: 'Baixar atualização' }));
  expect(screen.getByRole('dialog').textContent).toContain('0.3.0');
  expect(screen.getByRole('button', { name: 'Baixar atualização' })).toBeTruthy();
  expect(newer.close).toHaveBeenCalledOnce();
  expect(download).not.toHaveBeenCalled();
});

test('descarta consulta anterior ao clique e renovação pendente ao trocar de canal', async () => {
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  const button = await screen.findByRole('button', { name: 'Baixar atualização' });
  let finishPoll!: (value: unknown) => void;
  let finishClick!: (value: unknown) => void;
  check.mockImplementationOnce(() => new Promise(resolve => { finishPoll = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishClick = resolve; }))
    .mockResolvedValueOnce(null);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await userEvent.click(button);
  const poll = update(), click = update();
  await act(async () => {
    finishPoll(poll);
    window.dispatchEvent(new Event('online'));
    channels.listeners.get('desktop-updates-stable')!();
  });
  expect(poll.close).toHaveBeenCalledOnce();
  expect(check).toHaveBeenCalledTimes(3);
  expect(screen.getByText(/Verificando/)).toBeTruthy();
  await act(async () => { window.dispatchEvent(new CustomEvent('update-channel-change', { detail: 'beta' })); });
  await act(async () => { finishClick(click); });
  expect(click.close).toHaveBeenCalledOnce();
  expect(download).not.toHaveBeenCalled();
  expect(screen.queryByRole('status')).toBeNull();
});

test('mantém o app utilizável offline, salvo política obrigatória já verificada', async () => {
  check.mockRejectedValueOnce(new Error('offline'));
  const { default: UpdateBanner } = await import('./UpdateBanner');
  const { unmount } = render(<UpdateBanner />);
  expect((await screen.findByRole('status')).textContent).toMatch(/offline|conexão/i);
  unmount();

  localStorage.setItem('verified-mandatory-update', JSON.stringify({ version: '0.3.0', minimumVersion: '0.2.0', currentVersion: '0.1.0' }));
  check.mockRejectedValueOnce(new Error('offline'));
  render(<UpdateBanner />);
  expect(await screen.findByRole('dialog', { name: 'Atualização obrigatória' })).toBeTruthy();
});

test('não aplica bloqueio offline antigo depois que o aplicativo já foi atualizado', async () => {
  localStorage.setItem('verified-mandatory-update', JSON.stringify({ version: '0.3.0', minimumVersion: '0.2.0', currentVersion: '0.1.0' }));
  getVersion.mockResolvedValueOnce('0.3.0');
  check.mockRejectedValueOnce(new Error('offline'));
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  expect((await screen.findByRole('status')).textContent).toMatch(/continuar usando/i);
  expect(screen.queryByRole('dialog')).toBeNull();
});


test('reage ao sinal de publicação sem confiar nos dados dele nem reiniciar', async () => {
  const { default: UpdateBanner } = await import('./UpdateBanner');
  check.mockResolvedValueOnce(null);
  const { unmount } = render(<UpdateBanner />);
  await waitFor(() => expect(check).toHaveBeenCalledOnce());
  expect(screen.queryByRole('status')).toBeNull();
  const published = channels.listeners.get('desktop-updates-stable')!;
  await act(async () => { published(); published(); });
  expect(check).toHaveBeenCalledTimes(2);
  expect(check).toHaveBeenLastCalledWith(expect.objectContaining({
    target: 'windows-stable', headers: { Authorization: 'Bearer fixture' },
  }));
  expect(screen.getByText(/0\.2\.0/)).toBeTruthy();
  expect(download).not.toHaveBeenCalled();
  expect(relaunch).not.toHaveBeenCalled();
  unmount();
  expect(channels.remove).toHaveBeenCalledWith({ topic: 'desktop-updates-stable' });
  window.dispatchEvent(new Event('focus'));
  window.dispatchEvent(new Event('online'));
  expect(check).toHaveBeenCalledTimes(2);
});

test('descobre atualização em até um minuto mesmo sem sinal e libera o temporizador ao sair', async () => {
  const { default: UpdateBanner } = await import('./UpdateBanner');
  vi.useFakeTimers();
  check.mockResolvedValueOnce(null);
  const { unmount } = render(<UpdateBanner />);
  await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
  expect(check).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(screen.getByText(/0\.2\.0/)).toBeTruthy();
  unmount();
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(check).toHaveBeenCalledTimes(2);
});

test('confere ao voltar à janela e recuperar a conexão, sem apagar aviso válido por falha transitória', async () => {
  const { default: UpdateBanner } = await import('./UpdateBanner');
  check.mockRejectedValueOnce(new Error('offline'));
  render(<UpdateBanner />);
  await screen.findByText(/Sem conexão/);
  await act(async () => { window.dispatchEvent(new Event('online')); });
  expect(screen.getByText(/0\.2\.0/)).toBeTruthy();
  check.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(screen.getByText(/0\.2\.0/)).toBeTruthy();
  check.mockResolvedValueOnce(null);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(screen.queryByRole('status')).toBeNull();
});

test('repete uma consulta pendente uma vez se a versão sair durante a verificação', async () => {
  const { default: UpdateBanner } = await import('./UpdateBanner');
  let finish!: (value: null) => void;
  check.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<UpdateBanner />);
  await waitFor(() => expect(check).toHaveBeenCalledOnce());
  window.dispatchEvent(new Event('focus'));
  channels.listeners.get('desktop-updates-stable')!();
  expect(check).toHaveBeenCalledOnce();
  await act(async () => { finish(null); });
  expect(check).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/0\.2\.0/)).toBeTruthy();
});

test('preserva o download e o pacote pronto durante novas verificações', async () => {
  const { default: UpdateBanner } = await import('./UpdateBanner');
  let finish!: () => void;
  download.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  render(<UpdateBanner />);
  fireEvent.click(await screen.findByRole('button', { name: 'Baixar atualização' }));
  await act(async () => {
    channels.listeners.get('desktop-updates-stable')!();
    window.dispatchEvent(new Event('online'));
  });
  expect(screen.getByRole('progressbar')).toBeTruthy();
  await act(async () => { finish(); });
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(check).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button', { name: 'Instalar e reiniciar' })).toBeTruthy();
});

test('libera o pacote uma única vez se o download terminar depois de sair', async () => {
  const { default: UpdateBanner } = await import('./UpdateBanner');
  const fresh = update();
  let finish!: () => void;
  check.mockResolvedValueOnce(update()).mockResolvedValueOnce(fresh);
  download.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const { unmount } = render(<UpdateBanner />);
  await userEvent.click(await screen.findByRole('button', { name: 'Baixar atualização' }));
  unmount();
  await act(async () => { finish(); });
  expect(fresh.close).toHaveBeenCalledOnce();
  expect(install).not.toHaveBeenCalled();
});

test('troca de canal descarta respostas antigas e cancela a inscrição anterior', async () => {
  const { default: UpdateBanner } = await import('./UpdateBanner');
  let finish!: (value: unknown) => void;
  const close = vi.fn(async () => {});
  check.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(null);
  render(<UpdateBanner />);
  await waitFor(() => expect(check).toHaveBeenCalledOnce());
  await act(async () => {
    window.dispatchEvent(new CustomEvent('update-channel-change', { detail: 'beta' }));
  });
  await act(async () => { finish({ close }); });
  expect(close).toHaveBeenCalledOnce();
  expect(channels.remove).toHaveBeenCalledWith({ topic: 'desktop-updates-stable' });
  expect(channels.subscribe).toHaveBeenLastCalledWith('desktop-updates-beta');
  expect(screen.queryByRole('status')).toBeNull();
});
