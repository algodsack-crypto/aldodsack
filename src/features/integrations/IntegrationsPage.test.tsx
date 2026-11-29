import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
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
