import { cleanup, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import OrdersPage, { filterOrders, type Order } from './OrdersPage';

const orders = [
  { organization_id: 'first', id: 'a', external_order_id: 'ML-43', channel: 'ML', status: 'pending' },
  { organization_id: 'first', id: 'b', external_order_id: 'ML-42', channel: 'ML', status: 'paid' },
];
const invoke = vi.hoisted(() => vi.fn().mockResolvedValue({data:{results:[{orders:['ML-42'],invoice:{status:'authorized',id:'123',number:1,series:'1',key:'123',error:null}}]},error:null}));
vi.mock('../../lib/supabase', () => ({ supabase: {
  functions: { invoke },
  rpc: (name:string,args:Record<string,string>) => name==='search_orders'
    ? Promise.resolve({data:orders.filter(order=>order.organization_id===args.org_id),error:null})
    : Promise.resolve({data:{order:{currency:'BRL',subtotal_minor:0,discount_minor:0,fee_minor:0,freight_minor:0,tax_minor:0,total_minor:0},
      customer:null,items:[{order_id:'b',quantity:2,variation_id:'sku-1',sku:'sku-1',warehouse_id:'wh-1',total_minor:0,currency:'BRL'}],
      payments:[],shipments:[],returns:[],refunds:[],notes:[],events:[]},error:null}),
  from: (table: string) => ({
    select: () => ({
      organization: '',
      eq(_key: string, value: string) { this.organization = value; return this; },
      order() { return this; },
      range(from: number) {
        // The server caps responses at one record, below the requested page size.
        const rows = table === 'organizations' ? [{id:'first',name:'Loja A'},{id:'second',name:'Loja B'}]
          : orders.filter(order => order.organization_id === this.organization);
        return Promise.resolve({ data: rows.slice(from, from + 1), error: null });
      },
    }),
  }),
} }));

it('exibe os pedidos de ambas as páginas com situação em português', async () => {
  render(<OrdersPage />);
  expect(await screen.findByRole('region', { name: 'Lista de pedidos' })).toBeTruthy();
  expect((await screen.findByLabelText<HTMLSelectElement>('Organização')).selectedOptions[0].text).toBe('Loja A');
  expect(await screen.findByRole('row', { name: /ML-42.*Mercado Livre.*Pago/ })).toBeTruthy();
  await userEvent.click(screen.getByLabelText('Ver detalhes de ML-42'));
  expect(screen.getByText(/sku-1.*2 unidade/)).toBeTruthy();
  expect(screen.getByRole('row', { name: /ML-43.*Mercado Livre.*Pendente/ })).toBeTruthy();
  await userEvent.selectOptions(screen.getByLabelText('Organização'), 'second');
  await screen.findByText('Nenhum pedido encontrado.');
});

it('filtra pedidos por texto, canal e situação', () => {
  expect(filterOrders(orders as Order[],'43','ML','pending')).toEqual([orders[0]]);
  expect(filterOrders(orders as Order[],'inexistente','','')).toEqual([]);
});

it('seleciona só pedidos pagos do Mercado Livre e consulta a NF-e pelo servidor', async () => {
  cleanup();
  render(<OrdersPage />);
  await screen.findByRole('row', { name: /ML-42.*Mercado Livre.*Pago/ });
  await userEvent.click(screen.getByRole('button', { name: 'Selecionar até 50 pedidos pagos ML' }));
  expect((screen.getByLabelText('Selecionar pedido ML-42') as HTMLInputElement).checked).toBe(true);
  expect((screen.getByLabelText('Selecionar pedido ML-43') as HTMLInputElement).checked).toBe(false);
  await userEvent.click(screen.getByRole('button', { name: 'Consultar NF-e' }));
  expect(await screen.findByText('Consulta concluída.')).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith('mercado-livre-invoices',{body:{org:'first',action:'status',orderIds:['b']}});
});
