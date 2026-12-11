import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import HomePage from './HomePage';

afterEach(cleanup);

it('apresenta os principais fluxos operacionais sem inventar indicadores', async () => {
  const onNavigate = vi.fn();
  render(<HomePage role="manager" onNavigate={onNavigate} overview={<p>Indicadores reais</p>} />);

  expect(screen.getByRole('heading', { level: 1, name: 'Central de operações' })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Atalhos operacionais' })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Resumo operacional' })).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: /Acompanhar pedidos/ }));
  expect(onNavigate).toHaveBeenCalledWith('orders');
  await userEvent.click(screen.getByRole('button', { name: /Ver sincronização/ }));
  expect(onNavigate).toHaveBeenCalledWith('sync');
});

it('oculta atalhos sem permissão para o papel atual', () => {
  render(<HomePage role="viewer" onNavigate={vi.fn()} />);
  expect(screen.queryByRole('button', { name: /Ver sincronização/ })).toBeNull();
  expect(screen.getByRole('button', { name: /Acompanhar pedidos/ })).toBeTruthy();
});
