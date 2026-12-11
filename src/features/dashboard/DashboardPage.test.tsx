import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { DashboardCards, AlertList } from './DashboardPage';

test('apresenta indicadores operacionais em português', () => {
  render(<DashboardCards summary={{ available: 18, out_of_stock: 2, open_orders: 3, unmapped: 4 }} />);
  expect(screen.getByRole('region', { name: 'Visão geral do desempenho' }).className).toContain('metric-grid');
  expect(screen.getAllByRole('article')[0].className).toContain('metric-card');
  expect(screen.getByText('18')).toBeTruthy();
  expect(screen.getByText('2')).toBeTruthy();
  expect(screen.getByText('3')).toBeTruthy();
  expect(screen.getByText('4')).toBeTruthy();
  expect(screen.getByText('Estoque disponível')).toBeTruthy();
});

test('prioriza alertas sem saldo e anúncios sem vínculo', () => {
  render(<AlertList alerts={[
    { kind: 'unmapped', label: 'Anúncio MLB1', detail: 'Mercado Livre' },
    { kind: 'stockout', label: 'SKU-1', detail: 'Depósito A' },
  ]} />);
  const items = screen.getAllByRole('listitem');
  expect(items[0].textContent).toContain('SKU-1');
  expect(items[1].textContent).toContain('MLB1');
});
