import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import InventoryPage from './InventoryPage';

const state = vi.hoisted(() => ({ rpc: vi.fn().mockResolvedValue({ error: null }), role: 'operator',
  variations: [{ id: 'v', sku: 'AZ', ean: '000123' }] as { id: string; sku: string; ean: string | null }[],
  requests: [] as { table: string; from: number; to: number; filters: string[] }[] }));
vi.mock('../../lib/supabase', () => ({ supabase: { rpc: state.rpc, from(table: string) {
  const data: Record<string, unknown[]> = {
    organizations: [{ id: 'org', name: 'Loja' }], organization_members: [{ business_role: state.role }],
    variations: state.variations, warehouses: [{ id: 'a', name: 'Origem' }, { id: 'b', name: 'Destino' }],
    stock_movements: [{ id: 'm', variation_id: 'v', warehouse_id: 'a', operation: 'receipt', quantity: 5, reason: 'Nota fiscal 33' }],
    replenishment: [{ variation_id: 'v', sku: 'AZ', warehouse_id: 'a', suggested: 9 }],
  };
  const filters: string[] = [];
  const query = { select: () => query, eq: (column: string, value: string) => { filters.push(`${column}=${value}`); return query; },
    gte: (column: string, value: string) => { filters.push(`${column}>=${value}`); return query; },
    lt: (column: string, value: string) => { filters.push(`${column}<${value}`); return query; }, order: () => query,
    range: (start: number, end: number) => {
      state.requests.push({ table, from: start, to: end, filters: [...filters] });
      return Promise.resolve({ data: (data[table] ?? []).slice(start, end + 1), error: null });
    } };
  return query;
} } }));
const rpc = state.rpc;
afterEach(() => { cleanup(); vi.clearAllMocks(); state.role = 'operator';
  state.variations = [{ id: 'v', sku: 'AZ', ean: '000123' }]; state.requests.length = 0; });

async function chooseSku(sku='AZ') {
  const input=screen.getByLabelText<HTMLInputElement>('SKU');
  await userEvent.clear(input);
  await userEvent.type(input,sku);
}

it('permite pesquisar e selecionar o SKU por digitação',async()=>{
  render(<InventoryPage userId="user" />);
  expect(await screen.findByRole('region', { name: 'Saldos por depósito' })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Movimentar estoque' })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Histórico de estoque' })).toBeTruthy();
  const input=await screen.findByLabelText<HTMLInputElement>('SKU');
  expect(input.type).toBe('search');
  expect(input.getAttribute('list')).toBeTruthy();
  await chooseSku();
  expect(input.value).toBe('AZ');
  expect(document.querySelector(`datalist#${input.getAttribute('list')} option[value="AZ"]`)).toBeTruthy();
});

it('oferece SKUs além dos primeiros 100 na movimentação e no histórico',async()=>{
  state.variations=Array.from({length:101},(_,index)=>({
    id:`v${index+1}`,sku:`SKU-${String(index+1).padStart(3,'0')}`,ean:null,
  }));
  render(<InventoryPage userId="user" />);
  const input=await screen.findByLabelText<HTMLInputElement>('SKU');
  expect(document.querySelector(`datalist#${input.getAttribute('list')} option[value="SKU-101"]`)).toBeTruthy();
  const history=screen.getByLabelText<HTMLInputElement>('Filtrar histórico por SKU');
  expect(document.querySelector(`datalist#${history.getAttribute('list')} option[value="SKU-101"]`)).toBeTruthy();
});

it.each([['transfer','stock_transfer'],['damage','stock_reclassify']])('localiza EAN exato e confirma %s', async (op, name) => {
  if (op === 'damage') state.role = 'manager';
  render(<InventoryPage userId="user" />);
  const scan = await screen.findByLabelText('Ler código de barras');
  await userEvent.type(scan, '00123{Enter}');
  expect(screen.getByLabelText<HTMLInputElement>('SKU').value).toBe('');
  await userEvent.clear(scan);
  await userEvent.type(scan, '000123{Enter}');
  expect(screen.getByLabelText<HTMLInputElement>('SKU').value).toBe('AZ');
  await userEvent.selectOptions(screen.getByLabelText('Depósito'), 'a');
  await userEvent.selectOptions(screen.getByLabelText('Operação'), op);
  if (op === 'transfer') await userEvent.selectOptions(screen.getByLabelText('Depósito de destino'), 'b');
  await userEvent.type(screen.getByLabelText('Quantidade'), '2');
  await userEvent.type(screen.getByLabelText('Motivo'), 'Conferência');
  await userEvent.click(screen.getByRole('button', { name: 'Registrar movimentação' }));
  expect(rpc).toHaveBeenCalledWith(name, expect.objectContaining({ org_id: 'org', variation_id: 'v', warehouse_id: 'a',
    quantity: 2, reason: 'Conferência', ...(op === 'transfer' ? { destination_warehouse_id: 'b' } : { operation: 'damage' }) }));
});

it('envia recebimento ao RPC de recebimento com custo e origem', async () => {
  render(<InventoryPage userId="user" />);
  await screen.findByLabelText('Operação');
  await chooseSku();
  await userEvent.selectOptions(screen.getByLabelText('Depósito'),'a');
  await userEvent.selectOptions(screen.getByLabelText('Operação'),'receipt');
  await userEvent.type(screen.getByLabelText('Quantidade'),'3');
  await userEvent.type(screen.getByLabelText('Custo unitário (centavos)'),'1250');
  await userEvent.type(screen.getByLabelText('Motivo'),'Compra');
  await userEvent.click(screen.getByRole('button',{name:'Registrar movimentação'}));
  expect(rpc).toHaveBeenCalledWith('stock_receipt',expect.objectContaining({quantity:3,unit_cost_minor:1250,
    receipt_source:'purchase',reason:'Compra'}));
});

it('oculta operações destrutivas do operador', async () => {
  render(<InventoryPage userId="user" />);
  const operations = await screen.findByLabelText('Operação');
  expect(operations.querySelector('option[value="transfer"]')).toBeTruthy();
  expect(operations.querySelector('option[value="receipt"]')).toBeTruthy();
  expect(operations.querySelector('option[value="damage"]')).toBeNull();
  expect(operations.querySelector('option[value="adjust_out"]')).toBeNull();
  expect(operations.querySelector('option[value="capture"]')).toBeNull();
});

it('pagina histórico e aplica filtros de SKU, depósito e data no servidor', async () => {
  render(<InventoryPage userId="user" />);
  await screen.findByText('Nota fiscal 33');
  expect(state.requests.find(request => request.table === 'stock_movements')).toMatchObject({ from: 0, to: 49 });
  const skuFilter=screen.getByLabelText<HTMLInputElement>('Filtrar histórico por SKU');
  expect(skuFilter.type).toBe('search');
  expect(skuFilter.getAttribute('list')).toBeTruthy();
  await userEvent.type(skuFilter, 'AZ');
  await userEvent.selectOptions(screen.getByLabelText('Filtrar histórico por depósito'), 'a');
  await userEvent.type(screen.getByLabelText('Histórico desde'), '2026-11-01');
  expect(state.requests.some(request => request.table === 'stock_movements' &&
    request.filters.includes('variation_id=v') && request.filters.includes('warehouse_id=a') &&
    request.filters.some(filter => filter.startsWith('created_at>=')))).toBe(true);
});

it('exibe movimento e quantidade sugerida por depósito', async () => {
  render(<InventoryPage userId="user" />);
  expect(await screen.findByRole('row', { name: /Nota fiscal 33/ })).toBeTruthy();
  expect(await screen.findByRole('row', { name: /AZ.*Origem.*9/ })).toBeTruthy();
});
