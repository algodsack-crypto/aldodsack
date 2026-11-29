import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';

const downloadAndInstall = vi.fn(async () => {});
const relaunch = vi.fn(async () => {});
vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn(async () => ({ version: '0.2.0', downloadAndInstall })) }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch }));
vi.mock('../../lib/supabase', () => ({ supabase: null }));

beforeEach(() => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true });
  downloadAndInstall.mockClear();
  relaunch.mockClear();
});

test('avisa e instala a atualização sem desinstalar o aplicativo', async () => {
  const { default: UpdateBanner } = await import('./UpdateBanner');
  render(<UpdateBanner />);
  const button = await screen.findByRole('button', { name: 'Instalar atualização' });
  expect(screen.getByText(/0\.2\.0/)).toBeTruthy();
  await userEvent.click(button);
  await waitFor(() => expect(downloadAndInstall).toHaveBeenCalledOnce());
  expect(relaunch).toHaveBeenCalledOnce();
});
