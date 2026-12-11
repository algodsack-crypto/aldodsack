import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { SyncDashboard } from './SyncPage';

const jobs = [
  { id:'1', channel:'ML', account_name:'Loja ML', status:'pending', kind:'stock_write', attempt:2,
    next_attempt_at:'2026-11-29T20:00:00Z', error_message:'Limite temporário do provedor' },
  { id:'2', channel:'Shopee', account_name:'Loja Shopee', status:'dead_letter', kind:'stock_write', attempt:10,
    error_message:'Credencial expirada' },
];
const conflicts = [{ id:'c1', channel:'ML', account_name:'Loja ML', status:'open', central_quantity:8,
  external_quantity:11, source_version:7 }];
afterEach(cleanup);

test('exibe saúde, fila e logs sanitizados em português', () => {
  const { container } = render(<SyncDashboard jobs={jobs} conflicts={conflicts} role="viewer" />);
  expect(screen.getByRole('heading',{name:'Sincronização dos marketplaces'})).toBeTruthy();
  expect(screen.getByRole('region',{name:'Saúde das conexões'})).toBeTruthy();
  expect(screen.getByRole('region',{name:'Fila e histórico'})).toBeTruthy();
  expect(screen.getByRole('region',{name:'Conflitos'})).toBeTruthy();
  expect(screen.getByText('Aguardando processamento')).toBeTruthy();
  expect(screen.getByText('Falha permanente')).toBeTruthy();
  expect(screen.getByText('Estoque central: 8')).toBeTruthy();
  expect(container.innerHTML).not.toMatch(/access_token|refresh_token|authorization/i);
});

test('operador pode tentar novamente, mas não resolver conflito', () => {
  const retry=vi.fn(), resolve=vi.fn();
  render(<SyncDashboard jobs={jobs} conflicts={conflicts} role="operator" onRetry={retry} onResolve={resolve}/>);
  const retryButton=screen.getAllByRole('button',{name:'Tentar novamente'}).find(button=>!(button as HTMLButtonElement).disabled)!;
  fireEvent.click(retryButton);
  expect(retry).toHaveBeenCalledWith('2');
  expect((screen.getByRole('button',{name:'Manter estoque central'}) as HTMLButtonElement).disabled).toBe(true);
});

test('gerente resolve conflito escolhendo a versão esperada', () => {
  const resolve=vi.fn();
  render(<SyncDashboard jobs={[]} conflicts={conflicts} role="manager" onResolve={resolve}/>);
  fireEvent.click(screen.getByRole('button',{name:'Manter estoque central'}));
  expect(resolve).toHaveBeenCalledWith('c1','central',7);
  expect(screen.queryByRole('button',{name:'Aceitar estoque externo'})).toBeNull();
});
