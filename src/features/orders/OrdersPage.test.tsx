import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import OrdersPage, { filterOrders, type Order } from './OrdersPage';

const orders = [
  { organization_id: 'first', id: 'a', external_order_id: 'ML-43', channel: 'ML', status: 'pending' },
  { organization_id: 'first', id: 'b', external_order_id: 'ML-42', channel: 'ML', status: 'paid' },
];
const orderItems=[{organization_id:'first',order_id:'b',quantity:2,variation_id:'sku-1',warehouse_id:'wh-1'}];

vi.mock('../../lib/supabase', () => ({ supabase: {
  from: (table: string) => ({
    select: () => ({
      organization: '',
      eq(_key: string, value: string) { this.organization = value; return this; },
      order() { return this; },
      range(from: number) {
        // The server caps responses at one record, below the requested page size.
        const rows = table === 'organizations' ? [{id:'first',name:'Loja A'},{id:'second',name:'Loja B'}]
          : table === 'order_items' ? orderItems.filter(item=>item.organization_id===this.organization)
          : orders.filter(order => order.organization_id === this.organization);
        return Promise.resolve({ data: rows.slice(from, from + 1), error: null });
      },
    }),
  }),
} }));

it('exibe os pedidos de ambas as páginas com situação em português', async () => {
  render(<OrdersPage />);
  expect((await screen.findByLabelText<HTMLSelectElement>('Organização')).selectedOptions[0].text).toBe('Loja A');
  expect(await screen.findByRole('row', { name: /ML-42 Mercado Livre Pago/ })).toBeTruthy();
  await userEvent.click(screen.getByLabelText('Ver itens de ML-42'));
  expect(screen.getByText(/sku-1.*2 unidade/)).toBeTruthy();
  expect(screen.getByRole('row', { name: /ML-43 Mercado Livre Pendente/ })).toBeTruthy();
  await userEvent.selectOptions(screen.getByLabelText('Organização'), 'second');
  await screen.findByText('Nenhum pedido encontrado.');
});

it('filtra pedidos por texto, canal e situação', () => {
  expect(filterOrders(orders as Order[],'43','ML','pending')).toEqual([orders[0]]);
  expect(filterOrders(orders as Order[],'inexistente','','')).toEqual([]);
});
