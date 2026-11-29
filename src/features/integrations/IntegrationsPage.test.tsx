import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { AccountList } from './IntegrationsPage';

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
  expect((screen.getByRole('button', { name: /Conexão Shopee/ }) as HTMLButtonElement).disabled).toBe(true);
});
