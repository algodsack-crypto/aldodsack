import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import AppShell from '../../components/AppShell';
import OrganizationScope, { OrganizationProvider, OrganizationSelector, useOrganization } from './OrganizationScope';

const range = vi.hoisted(() => vi.fn());
vi.mock('../../lib/supabase', () => ({ supabase: {
  from: () => ({ select() { return this; }, order() { return this; }, range }),
} }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  range.mockReset();
});

function SharedShell() {
  const { role } = useOrganization();
  return <AppShell route="home" role={role} onNavigate={vi.fn()} onSignOut={vi.fn()} organizationControl={<OrganizationSelector />}>
    <OrganizationScope>{organizationId => <output aria-label="Organização ativa">{organizationId}</output>}</OrganizationScope>
  </AppShell>;
}

it('troca organização, conteúdo e permissões usando a mesma seleção', async () => {
  render(<OrganizationProvider userId="user" loadAccess={async () => [
    { id: 'org-viewer', name: 'Loja A', role: 'viewer' },
    { id: 'org-admin', name: 'Loja B', role: 'administrator' },
  ]}><SharedShell /></OrganizationProvider>);

  expect((await screen.findByLabelText('Organização') as HTMLSelectElement).value).toBe('org-viewer');
  expect(screen.getByLabelText('Organização ativa').textContent).toBe('org-viewer');
  expect(screen.getByRole('button', { name: 'Integrações' }).hasAttribute('disabled')).toBe(true);

  await userEvent.selectOptions(screen.getByLabelText('Organização'), 'org-admin');
  await waitFor(() => expect(screen.getByLabelText('Organização ativa').textContent).toBe('org-admin'));
  expect(screen.getByRole('button', { name: 'Integrações' }).hasAttribute('disabled')).toBe(false);
});

const shop = { id: 'store', name: 'Loja', role: 'viewer' } as const;
const admin = { id: 'other', name: 'Outra loja', role: 'administrator' } as const;

it('ignora uma resposta tardia depois do tempo limite e da recuperação automática', async () => {
  vi.useFakeTimers();
  let finish!: (rows: (typeof admin)[]) => void;
  const loadAccess = vi.fn().mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce([shop]);
  render(<OrganizationProvider userId="user" loadAccess={loadAccess}><SharedShell /></OrganizationProvider>);

  await act(() => vi.advanceTimersByTimeAsync(15_000));
  expect(screen.getByRole('alert').textContent).toMatch(/tempo/i);
  expect(screen.queryByLabelText('Organização ativa')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(screen.getByLabelText('Organização ativa').textContent).toBe(shop.id);

  await act(async () => finish([admin]));
  expect(screen.getByLabelText('Organização ativa').textContent).toBe(shop.id);
  expect(screen.getByRole('button', { name: 'Integrações' })).toHaveProperty('disabled', true);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(loadAccess).toHaveBeenCalledTimes(2);
});

it.each(['online', 'focus'])('tenta novamente em %s apenas após falha, sem sobrepor tentativas', async event => {
  vi.useFakeTimers();
  const loadAccess = vi.fn().mockRejectedValueOnce(new Error('detalhes internos'))
    .mockReturnValueOnce(new Promise(() => {}));
  const { unmount } = render(<OrganizationProvider userId="user" loadAccess={loadAccess}><SharedShell /></OrganizationProvider>);
  await act(async () => {});
  expect(screen.getByRole('alert').textContent).toBe('Não foi possível carregar as organizações.');
  fireEvent(window, new Event(event));
  fireEvent(window, new Event(event));
  expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
  expect(loadAccess).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(15_000));
  unmount();
  fireEvent(window, new Event(event));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(loadAccess).toHaveBeenCalledTimes(2);
});

it('não repete automaticamente um resultado vazio e permite atualizar o acesso', async () => {
  vi.useFakeTimers();
  const loadAccess = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([shop]);
  render(<OrganizationProvider userId="user" loadAccess={loadAccess}><SharedShell /></OrganizationProvider>);
  await act(async () => {});
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByLabelText('Organização ativa')).toBeNull();
  fireEvent(window, new Event('online'));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(loadAccess).toHaveBeenCalledTimes(1);
  await act(async () => screen.getByRole('button', { name: 'Tentar novamente' }).click());
  expect(screen.getByLabelText('Organização ativa').textContent).toBe(shop.id);
});

it('descarta o acesso anterior já na primeira renderização de cada usuário', async () => {
  let finish!: (rows: (typeof admin)[]) => void;
  const loadAccess = vi.fn().mockResolvedValueOnce([admin])
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce([shop]);
  const show = vi.fn((id: string) => <output>{id}</output>);
  const session = (userId: string) => <OrganizationProvider userId={userId} loadAccess={loadAccess}>
    <OrganizationScope>{show}</OrganizationScope>
  </OrganizationProvider>;
  const { rerender } = render(session('first'));
  await screen.findByText(admin.id);
  show.mockClear();
  rerender(session('second'));
  expect(show).not.toHaveBeenCalled();
  rerender(session('third'));
  await screen.findByText(shop.id);
  await act(async () => finish([admin]));
  expect(show).not.toHaveBeenCalledWith(admin.id);
  expect(screen.getByText(shop.id)).toBeTruthy();
});

it('aplica o mesmo limite e permite tentar de novo sem provedor compartilhado', async () => {
  vi.useFakeTimers();
  range.mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValueOnce({ data: [shop] }).mockResolvedValueOnce({ data: [] });
  render(<OrganizationScope>{id => <output>{id}</output>}</OrganizationScope>);
  await act(() => vi.advanceTimersByTimeAsync(15_000));
  expect(screen.getByRole('alert').textContent).toMatch(/tempo/i);
  await act(async () => screen.getByRole('button', { name: 'Tentar novamente' }).click());
  expect(screen.getByText(shop.id)).toBeTruthy();
});
