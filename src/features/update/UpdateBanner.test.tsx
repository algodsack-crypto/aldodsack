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
vi.mock('@tauri-apps/plugin-updater', () => ({ check }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion }));
vi.mock('../../lib/supabase', () => ({ supabase: null }));

afterEach(() => { cleanup(); vi.useRealTimers(); });

beforeEach(() => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true });
  localStorage.clear();
  check.mockReset();
  check.mockResolvedValue({
    currentVersion: '0.1.0', version: '0.2.0', body: 'Melhorias', download, install,
    rawJson: { channel: 'stable', minimum_version: '0.1.0', mandatory: false, target: 'windows', arch: 'x86_64' },
  });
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

test('não instala nem reinicia quando a validação da assinatura falha', async () => {
  download.mockRejectedValueOnce(new Error('signature verification failed'));
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  await userEvent.click(await screen.findByRole('button', { name: 'Baixar atualização' }));
  expect((await screen.findByRole('status')).textContent).toMatch(/assinatura.*falhou/i);
  expect(install).not.toHaveBeenCalled();
  expect(relaunch).not.toHaveBeenCalled();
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
