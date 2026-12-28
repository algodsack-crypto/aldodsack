import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from './App';
import OrganizationScope from './features/organizations/OrganizationScope';

const { rpc, memberships, filter, abortSignal } = vi.hoisted(() => ({
  rpc: vi.fn(async (name: string) => ({
    data: name === 'fiscal_day_summary'
      ? [{ missing_paid: 0, insufficient_stock: 0, unmapped_line: 0, dispatched: 0 }] : [],
    error: null,
  })),
  memberships: vi.fn(),
  filter: vi.fn(),
  abortSignal: vi.fn(),
}));
vi.mock('./features/auth/useSession', () => ({ useSession: () => ({ userId: 'user' }) }));
vi.mock('./features/automations/AutomationsPage', () => ({
  default: () => <OrganizationScope>{id => <h1>Automações de {id}</h1>}</OrganizationScope>,
}));
vi.mock('./features/update/UpdateBanner', () => ({ default: () => null }));
vi.mock('./lib/supabase', () => ({ supabase: {
  rpc,
  from: (table: string) => ({
    abortSignal,
    select() { return this; },
    order() { return this; },
    eq(column: string, value: string) { filter(column, value); return this; },
    range: async (from: number) => ({
      error: null,
      data: from ? [] : table === 'organizations'
        ? [{ id: 'other', name: 'Outra loja' }, { id: 'mine', name: 'Minha loja' }]
        : await memberships(),
    }),
  }),
} }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('abre a Central de automações em Operação e acompanha a organização selecionada', async () => {
  memberships.mockResolvedValueOnce([
    { organization_id: 'other', business_role: 'operator' },
    { organization_id: 'mine', business_role: 'viewer' },
  ]);
  render(<App />);
  const operation = within(screen.getByRole('region', { name: 'Operação' }));
  const button = operation.getByRole('button', { name: 'Central de automações' });
  fireEvent.click(button);
  expect(await screen.findByRole('heading', { name: 'Automações de other' })).toBeTruthy();
  expect(button.getAttribute('aria-current')).toBe('page');
  fireEvent.change(screen.getByLabelText('Organização'), { target: { value: 'mine' } });
  expect(screen.getByRole('heading', { name: 'Automações de mine' })).toBeTruthy();
});

it('mostra a espera e o erro na NF-e e abre a fila autorizada após nova tentativa na mesma tela', async () => {
  vi.useFakeTimers({ now: new Date('2026-12-24T02:30:00Z') });
  memberships.mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValueOnce([{ organization_id: 'mine', business_role: 'operator' }]);
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: 'Emissão de NF-e' }));
  const main = within(screen.getByRole('main'));
  expect(main.getByRole('status').textContent).toContain('Carregando organizações');
  await act(() => vi.advanceTimersByTimeAsync(15_000));
  expect(main.getByRole('alert').textContent).toMatch(/tempo/i);
  expect(abortSignal.mock.calls[0][0].aborted).toBe(true);
  expect(rpc).not.toHaveBeenCalled();

  await act(async () => main.getByRole('button', { name: 'Tentar novamente' }).click());
  expect(filter).toHaveBeenCalledWith('user_id', 'user');
  expect(screen.queryByText('Outra loja')).toBeNull();
  expect(screen.getByLabelText('Organização')).toHaveProperty('value', 'mine');
  const day = { org_id: 'mine', dispatch_day: '2026-12-23' };
  expect(rpc.mock.calls).toEqual([
    ['fiscal_day_queue', { ...day, result_after: '', result_limit: 500, result_offset: 0 }],
    ['fiscal_day_summary', day],
  ]);
  expect(main.getByText('Nenhuma venda do Mercado Livre.')).toBeTruthy();
});

it('mantém a fila bloqueada se o vínculo continuar indisponível ou o papel for inválido', async () => {
  vi.useFakeTimers();
  memberships.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce([{ organization_id: 'other', business_role: 'unknown' }]);
  render(<App />);
  await act(async () => screen.getByRole('button', { name: 'Emissão de NF-e' }).click());
  const main = within(screen.getByRole('main'));
  expect(main.getByRole('alert').textContent).toContain('Não foi possível carregar');
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(main.getByRole('alert').textContent).toContain('Não foi possível carregar');
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(main.getByRole('status').textContent).toBe('Nenhuma organização disponível.');
  expect(screen.queryByLabelText('Organização')).toBeNull();
  expect(rpc).not.toHaveBeenCalled();
});
