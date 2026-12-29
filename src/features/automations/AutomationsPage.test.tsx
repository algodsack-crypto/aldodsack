import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AutomationWorkspace } from './AutomationsPage';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../lib/supabase', () => ({ supabase: { rpc } }));
const now = '2026-12-28T14:01:00Z';
const invoice = {
  kind: 'invoices', scheduled: true, configured: true, minutes: 5, used: 4,
  last: '2026-12-28T14:00:00Z', next: '2026-12-28T14:05:00Z', waiting: 3,
};
const account = {
  id: 'seller', name: 'Loja', connected: true, canManage: true, routines: [invoice],
  history: [
    { kind: 'invoices', at: now, event: 'completed', total: 4, errors: 0 },
    { kind: 'invoices', at: now, event: 'timeout', total: 0, errors: 1 },
  ],
};
const response = (accounts = [account]) => ({ abortSignal: async () => ({ data: { now, accounts }, error: null }) });
afterEach(() => { cleanup(); vi.useRealTimers(); rpc.mockReset(); });

it('mostra horários de Brasília, distingue processamento de erro e filtra o histórico em modo consulta', async () => {
  rpc.mockReturnValue(response([{ ...account, canManage: false }]));
  render(<AutomationWorkspace org="org" />);
  const row = within(await screen.findByRole('article'));
  expect(row.getByText('3 em acompanhamento')).toBeTruthy();
  expect(row.getByText('Ativa')).toBeTruthy();
  expect(row.getByText('11:05:00')).toBeTruthy();
  expect(row.queryByRole('button')).toBeNull();
  expect(screen.getByText('4 pedidos enviados')).toBeTruthy();
  fireEvent.click(screen.getByText('Só falhas'));
  expect(screen.queryByText('4 pedidos enviados')).toBeNull();
  expect(screen.getByText('Sem confirmação')).toBeTruthy();
});

it('só envia o comando confirmado e recarrega a conta selecionada', async () => {
  rpc.mockReturnValue(response([account, { ...account, id: 'second', name: 'Loja 2' }]));
  render(<AutomationWorkspace org="org" />);
  fireEvent.change(await screen.findByLabelText('Conta Mercado Livre'), { target: { value: 'second' } });
  fireEvent.click(screen.getByText('Executar agora'));
  expect(screen.getByRole('dialog').textContent).toContain('notas reais');
  fireEvent.click(screen.getByText('Cancelar'));
  expect(rpc).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Pausar'));
  fireEvent.click(screen.getByText('Confirmar'));
  expect(await screen.findByText('Emissão de NF-e pausada.')).toBeTruthy();
  expect(rpc).toHaveBeenNthCalledWith(2, 'automation_action',
    { org_id: 'org', account_id: 'second', routine: 'invoices', command: 'pause' });
  await waitFor(() => expect(rpc).toHaveBeenLastCalledWith('automation_center_v2', { org_id: 'org' }));
});

it('preserva o último resultado e bloqueia ações durante falha de leitura', async () => {
  rpc.mockReturnValueOnce(response()).mockReturnValueOnce({ abortSignal: async () => ({ error: {} }) })
    .mockReturnValue(response([]));
  render(<AutomationWorkspace org="org" />);
  await screen.findByRole('article');
  fireEvent.click(screen.getByText('Atualizar'));
  expect((await screen.findByRole('alert')).textContent).toContain('desatualizados');
  expect((screen.getByText('Pausar') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText('Atualizar'));
  await screen.findByText(/Nenhuma conta/);
  expect(screen.queryByRole('article')).toBeNull();
});

it('respeita o limite de 50, consulta a cada 15 segundos e para ao sair', async () => {
  vi.useFakeTimers();
  rpc.mockReturnValue(response([{ ...account, routines: [{ ...invoice, used: 50 }] }]));
  const view = render(<AutomationWorkspace org="org" />);
  await act(() => vi.advanceTimersByTimeAsync(14999));
  expect((screen.getByText('Executar agora') as HTMLButtonElement).disabled).toBe(true);
  expect(rpc).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(rpc).toHaveBeenCalledTimes(2);
  view.unmount();
  await vi.advanceTimersByTimeAsync(30000);
  expect(rpc).toHaveBeenCalledTimes(2);
});

it('impede confirmar uma emissão quando o servidor já ocupou o ciclo', async () => {
  vi.useFakeTimers();
  rpc.mockReturnValueOnce(response()).mockReturnValue(response([{ ...account, routines: [{ ...invoice, used: 50 }] }]));
  render(<AutomationWorkspace org="org" />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  fireEvent.click(screen.getByText('Executar agora'));
  await act(() => vi.advanceTimersByTimeAsync(15000));
  const confirm = screen.getByText('Confirmar') as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.click(confirm);
  expect(rpc).toHaveBeenCalledTimes(2);
});
