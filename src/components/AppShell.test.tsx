import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AppShell, { AuthorizedRoute, isRouteAllowed, type AppRoute } from './AppShell';
import Dialog from './Dialog';
import { ToastProvider, useToast } from './ToastProvider';
import DataTable from './DataTable';

afterEach(cleanup);

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

const route: AppRoute = 'dashboard';

it('oferece navegação agrupada, preserva foco e informa permissões', async () => {
  const onNavigate = vi.fn();
  const { rerender } = render(
    <AppShell route={route} onNavigate={onNavigate} role="viewer" onSignOut={vi.fn()}>
      <h1>Painel operacional</h1>
    </AppShell>,
  );

  expect(screen.getByRole('navigation', { name: 'Navegação principal' })).toBeTruthy();
  expect(screen.getByLabelText('Gerenciador E-commerce').classList.contains('brand-lockup')).toBe(true);
  expect(screen.getByText('Central de operações')).toBeTruthy();
  expect(screen.getByRole('button', { name: /Painel/ }).getAttribute('aria-current')).toBe('page');
  expect(screen.getByRole('button', { name: /Integrações/ }).hasAttribute('disabled')).toBe(true);
  await userEvent.click(screen.getByRole('button', { name: /Estoque/ }));
  expect(onNavigate).toHaveBeenCalledWith('inventory');

  rerender(
    <AppShell route="inventory" onNavigate={onNavigate} role="viewer" onSignOut={vi.fn()}>
      <h1>Estoque central</h1>
    </AppShell>,
  );
  expect(document.activeElement).toBe(screen.getByRole('main'));
});

it('coloca IA exatamente entre o aviso de atualização e Sair', () => {
  render(
    <AppShell route={route} onNavigate={vi.fn()} role="administrator" onSignOut={vi.fn()}
      sidebarFooter={<div data-testid="aviso-atualização">Atualização disponível — versão 0.1.8</div>}>
      <h1>Painel</h1>
    </AppShell>,
  );
  const sidebar = within(screen.getByRole('complementary'));
  const ai = sidebar.getByRole('button', { name: 'IA' });
  expect(ai.previousElementSibling).toBe(sidebar.getByTestId('aviso-atualização').parentElement);
  expect(ai.nextElementSibling).toBe(sidebar.getByRole('button', { name: 'Sair' }));
});

it('abre IA pelo teclado no menu compacto e move o foco para o conteúdo', async () => {
  const user = userEvent.setup();
  const onNavigate = vi.fn();
  const { rerender } = render(
    <AppShell route={route} onNavigate={onNavigate} role="viewer" onSignOut={vi.fn()}><h1>Painel</h1></AppShell>,
  );
  const menu = screen.getByRole('button', { name: 'Menu' });
  menu.focus();
  await user.keyboard('{Enter}');
  expect(menu.getAttribute('aria-expanded')).toBe('true');
  expect(document.getElementById(menu.getAttribute('aria-controls')!)?.classList.contains('sidebar-open')).toBe(true);

  const ai = screen.getByRole('button', { name: 'IA' });
  ai.focus();
  await user.keyboard('{Enter}');
  expect(onNavigate).toHaveBeenCalledWith('ai');
  expect(isRouteAllowed('viewer', 'ai')).toBe(true);

  rerender(<AppShell route="ai" onNavigate={onNavigate} role="viewer" onSignOut={vi.fn()}><h1>Central de IA</h1></AppShell>);
  expect(ai.getAttribute('aria-current')).toBe('page');
  expect(menu.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(screen.getByRole('main'));
});

it('recolhe o menu compacto ao escolher a Central de IA que já está ativa', async () => {
  const user = userEvent.setup();
  render(<AppShell route="ai" onNavigate={vi.fn()} role="viewer" onSignOut={vi.fn()}><h1>Central de IA</h1></AppShell>);
  const menu = screen.getByRole('button', { name: 'Menu' });
  await user.click(menu);
  await user.click(screen.getByRole('button', { name: 'IA' }));
  expect(menu.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(screen.getByRole('main'));
});

it('desmonta a rota proibida imediatamente quando o papel da organização muda', async () => {
  function Harness() {
    const [role, setRole] = React.useState<'administrator' | 'viewer'>('administrator');
    const [activeRoute, setActiveRoute] = React.useState<AppRoute>('integrations');
    return <>
      <button onClick={() => setRole('viewer')}>Trocar para visualizador</button>
      <AuthorizedRoute route={activeRoute} role={role} onRedirect={setActiveRoute}>{safeRoute =>
        safeRoute === 'integrations' ? <section data-testid="integrações-proibidas">Integrações privadas</section> : <h1>Painel seguro</h1>
      }</AuthorizedRoute>
    </>;
  }
  const React = await import('react');
  render(<Harness />);
  expect(screen.getByTestId('integrações-proibidas')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Trocar para visualizador' }));
  expect(screen.queryByTestId('integrações-proibidas')).toBeNull();
  expect(screen.getByRole('heading', { name: 'Painel seguro' })).toBeTruthy();
});

it('persiste tema e respeita preferência do sistema', async () => {
  const matchMedia = vi.fn(() => ({ matches: true }) as MediaQueryList);
  Object.defineProperty(window, 'matchMedia', { value: matchMedia, configurable: true });
  render(<AppShell route={route} onNavigate={vi.fn()} role="administrator" onSignOut={vi.fn()}><h1>Painel</h1></AppShell>);
  expect(document.documentElement.dataset.theme).toBe('dark');
  await userEvent.selectOptions(screen.getByLabelText('Tema'), 'light');
  expect(localStorage.getItem('app-theme')).toBe('light');
  expect(document.documentElement.dataset.theme).toBe('light');
  await userEvent.selectOptions(screen.getByLabelText('Canal de atualização'), 'beta');
  expect(localStorage.getItem('update-channel')).toBe('beta');
});

it('prende o foco no diálogo e o restaura ao fechar', async () => {
  function Harness() {
    const [open, setOpen] = React.useState(false);
    return <><button onClick={() => setOpen(true)}>Abrir</button><Dialog open={open} title="Confirmar ação" onClose={() => setOpen(false)}><button>Confirmar</button><button>Cancelar</button></Dialog></>;
  }
  const React = await import('react');
  render(<Harness />);
  const opener = screen.getByRole('button', { name: 'Abrir' });
  await userEvent.click(opener);
  expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it('anuncia toasts e permite dispensá-los', async () => {
  function Trigger() {
    const toast = useToast();
    return <button onClick={() => toast.success('Alterações salvas')}>Salvar</button>;
  }
  render(<ToastProvider><Trigger /></ToastProvider>);
  await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
  const status = screen.getByRole('status');
  expect(status.textContent).toContain('Alterações salvas');
  await userEvent.click(within(status).getByRole('button', { name: 'Dispensar notificação' }));
  expect(screen.queryByText('Alterações salvas')).toBeNull();
});

it('pesquisa, ordena e pagina tabelas largas pelo teclado', async () => {
  const rows = [{ id: '1', sku: 'B', stock: 2 }, { id: '2', sku: 'A', stock: 9 }, { id: '3', sku: 'C', stock: 1 }];
  render(<DataTable caption="Saldo por SKU" rows={rows} rowKey={row => row.id} pageSize={2} columns={[
    { key: 'sku', header: 'SKU', value: row => row.sku, sortable: true },
    { key: 'stock', header: 'Estoque', value: row => row.stock, sortable: true, filterable: true },
  ]} />);
  expect(screen.getAllByRole('row')).toHaveLength(3);
  await userEvent.click(screen.getByRole('button', { name: /Ordenar por SKU/ }));
  expect(screen.getByRole('columnheader', { name: /SKU/ }).getAttribute('aria-sort')).toBe('ascending');
  expect(screen.getAllByRole('row')[1].textContent).toContain('A');
  await userEvent.type(screen.getByLabelText('Pesquisar na tabela'), 'C');
  expect(screen.getAllByRole('row')).toHaveLength(2);
  expect(screen.getByText('C')).toBeTruthy();
  await userEvent.clear(screen.getByLabelText('Pesquisar na tabela'));
  await userEvent.selectOptions(screen.getByLabelText('Filtrar por Estoque'), '1');
  expect(screen.getAllByRole('row')).toHaveLength(2);
  expect(screen.getByText('C')).toBeTruthy();
});
