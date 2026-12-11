import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import PageHeader from './PageHeader';
import StatusBadge from './StatusBadge';
import Surface from './Surface';

afterEach(cleanup);

it('organiza contexto, título, descrição e ação principal da página', () => {
  render(<PageHeader eyebrow="Operação" title="Estoque central" description="Controle os saldos disponíveis.">
    <button>Nova movimentação</button>
  </PageHeader>);

  expect(screen.getByRole('heading', { level: 1, name: 'Estoque central' })).toBeTruthy();
  expect(screen.getByText('Operação')).toBeTruthy();
  expect(screen.getByText('Controle os saldos disponíveis.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Nova movimentação' })).toBeTruthy();
});

it('rotula superfícies operacionais e preserva ações contextuais', () => {
  render(<Surface title="Movimentar estoque" description="Registre entradas e saídas." actions={<button>Ajuda</button>}>
    <p>Formulário</p>
  </Surface>);

  const section = screen.getByRole('region', { name: 'Movimentar estoque' });
  expect(section).toBeTruthy();
  expect(screen.getByText('Registre entradas e saídas.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Ajuda' })).toBeTruthy();
});

it('combina texto e tom sem depender apenas de cor', () => {
  render(<StatusBadge tone="success">Conectada</StatusBadge>);
  const badge = screen.getByText('Conectada');
  expect(badge.className).toContain('status-badge');
  expect(badge.className).toContain('success');
});
