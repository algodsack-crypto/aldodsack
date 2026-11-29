import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { AccountList } from './IntegrationsPage';

afterEach(cleanup);

test('apresenta os cinco estados sem expor campos internos', () => {
  const accounts = ['disconnected','pending','connected','expired','error'].map(status => ({
    status, id: status, channel: 'ML', name: 'Loja', token_ref: 'private-fixture',
  }));
  const { container } = render(<AccountList accounts={accounts} />);
  for (const label of ['Desconectada','Pendente','Conectada','Expirada','Erro']) {
    expect(screen.getByText(label)).toBeTruthy();
  }
  expect(container.innerHTML).not.toContain('private-fixture');
});

test('permite iniciar a conexão somente para uma conta Mercado Livre desconectada', async () => {
  const connect = vi.fn();
  render(<AccountList accounts={[
    { status: 'disconnected', id: 'ml', channel: 'ML', name: 'Loja ML' },
    { status: 'disconnected', id: 'shopee', channel: 'Shopee', name: 'Loja Shopee' },
  ]} onConnect={connect} />);
  await userEvent.click(screen.getByRole('button', { name: 'Conectar Mercado Livre' }));
  expect(connect).toHaveBeenCalledWith(expect.objectContaining({ id: 'ml' }));
  expect((screen.getByRole('button', { name: 'Conectar Shopee' }) as HTMLButtonElement).disabled).toBe(true);
});

test('Mercado Pago mostra capacidades e bloqueia conexão sem configuração', async () => {
  render(<AccountList accounts={[{
    status: 'disconnected', id: 'mp', channel: 'MP', name: 'Financeiro',
    configurationStatus: 'unconfigured', payment_read_enabled: false, refund_read_enabled: false,
  }]} onConnect={vi.fn()} onDisconnect={vi.fn()} />);
  expect(screen.getByText('Pagamentos: desativado')).toBeTruthy();
  expect(screen.getByText('Reembolsos: desativado')).toBeTruthy();
  expect(screen.getByText('Configure as credenciais do Mercado Pago no servidor.')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Conectar Mercado Pago' }) as HTMLButtonElement).disabled).toBe(true);
});

test('Mercado Pago conectado permite desconectar sem mostrar segredos', async () => {
  const disconnect = vi.fn();
  const { container } = render(<AccountList accounts={[{
    status: 'connected', id: 'mp', channel: 'MP', name: 'Financeiro',
    configurationStatus: 'configured', payment_read_enabled: true, refund_read_enabled: true,
  }]} onDisconnect={disconnect} />);
  await userEvent.click(screen.getByRole('button', { name: 'Desconectar Mercado Pago' }));
  expect(disconnect).toHaveBeenCalledWith(expect.objectContaining({ id: 'mp' }));
  expect(container.innerHTML).not.toMatch(/access_token|refresh_token|client_secret/);
});

test('Mercado Pago conectado permite vincular a conta de pedidos no fluxo normal', async () => {
  const configure = vi.fn();
  render(<AccountList accounts={[
    { status: 'connected', id: 'mp', channel: 'MP', name: 'Financeiro', configurationStatus: 'configured' },
    { status: 'connected', id: 'ml', channel: 'ML', name: 'Loja principal' },
  ]} onConfigureLink={configure} />);
  await userEvent.selectOptions(screen.getByLabelText('Conta de pedidos para Financeiro'), 'ML:ml');
  await userEvent.click(screen.getByRole('button', { name: 'Vincular pedidos' }));
  expect(configure).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'mp' }), expect.objectContaining({ id: 'ml', channel: 'ML' }),
  );
});

test('mostra diagnóstico, escopos, última sincronização e permite reconectar/desconectar marketplace', async () => {
  const connect = vi.fn(), disconnect = vi.fn();
  render(<AccountList accounts={[{
    status: 'connected', id: 'ml', channel: 'ML', name: 'Loja ML', configurationStatus: 'configured',
    capabilities: ['catalog.read', 'orders.read', 'stock.write'], country: 'BR', contractVersion: 'v2',
    lastSyncedAt: '2026-11-29T12:00:00Z', diagnostic: 'Sincronização saudável',
  }]} onConnect={connect} onDisconnect={disconnect} />);
  expect(screen.getByText('Sincronização saudável')).toBeTruthy();
  expect(screen.getByText(/catalog.read, orders.read, stock.write/)).toBeTruthy();
  expect(screen.getByText(/BR · v2/)).toBeTruthy();
  expect(screen.getByText(/29\/11\/2026/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Reconectar Mercado Livre' }));
  await userEvent.click(screen.getByRole('button', { name: 'Desconectar Mercado Livre' }));
  expect(connect).toHaveBeenCalledTimes(1);
  expect(disconnect).toHaveBeenCalledTimes(1);
});

test('Shopee remains visibly unavailable until approval and credentials are configured', () => {
  render(<AccountList accounts={[{
    status: 'disconnected', id: 'shopee', channel: 'Shopee', name: 'Loja Shopee',
    configurationStatus: 'unconfigured', capabilities: [], country: 'BR', contractVersion: 'v2',
    diagnostic: 'Aguardando aprovação oficial e credenciais da Shopee',
  }]} onConnect={vi.fn()} />);
  expect(screen.getByText('Aguardando aprovação oficial e credenciais da Shopee')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Conectar Shopee' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/Operações de escrita permanecem desativadas/)).toBeTruthy();
});
