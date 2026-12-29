import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Records from './Records';
import type { Data, Item, Ticket } from './types';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../lib/supabase', () => ({ supabase: { rpc } }));
const props = { org: 'org', account: 'seller', refresh: vi.fn(), manage: true, admin: true };
const item: Item = {
  id: 'MLB1:', sku: 'AZ01', title: 'Camiseta', mlb: 'MLB1', variant: '', variation: '', photo: null,
  barcode: null, inventory: 'INV1', local: 8, total: 10, available: 8, unavailable: 2, details: { damaged: 2 },
  observed: '2026-12-12T13:00:00Z', restricted: false, suggested: null, urgency: null, history: [], cost: 400,
  transit: 0, planned: 0, send: null, daily: null, coverage: null, trend: null, need: null, reason: '', risk: '',
};
const data: Data = {
  items: [item], now: '2026-12-15T01:00:00Z', since: '2026-10-01', pending: false, paused: false, errors: [], last: null,
  tickets: [], movements: [], sales: [], settings: { days: 30, period: 30, lead: 0, safety: 0, idle: 30, aging: 60 },
  shipments: [{ id: 'ship', status: 'discrepancy', reference: 'REF-02', center: '', appointment: '', created: '',
    history: [], boxes: [], lines: [{ id: item.id, box: 'CX-4', qty: 6, checked: 6, received: 3 }] }],
};
const ticket: Ticket = { id: 'uuid', kind: 'issue', category: 'Avaria', item: item.id, ref: 'A1', qty: 1,
  value: null, due: '2026-12-13', notes: 'Caixa aberta', state: 'open', at: '2026-12-12' };

beforeEach(() => { rpc.mockReset().mockResolvedValue({ error: null }); props.refresh.mockClear(); });
afterEach(cleanup);
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
async function saved() {
  await waitFor(() => expect(props.refresh).toHaveBeenCalledTimes(1));
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(rpc.mock.calls[0][0]).toBe('full_save');
  expect(rpc.mock.calls[0][1]).toMatchObject({ org_id: 'org', account_id: 'seller' });
  return rpc.mock.calls[0][1].payload;
}

it('usa evidências do estoque e da caixa e registra apenas o saldo faltante', async () => {
  render(<Records {...props} section="issues" data={data} admin={false}/>);
  expect(screen.getByText('Avaria · 2 un.')).toBeTruthy();
  click(/Registrar divergência · Falta/);
  change('Prazo','2026-12-25');
  click('Salvar registro');
  expect(await saved()).toMatchObject({ kind:'issue', item:'MLB1:', qty:3, category:'Falta no recebimento',
    ref:'REF-02', due:'2026-12-25', notes:expect.stringContaining('CX-4'), value:null, state:'open' });
});

it('sinaliza atraso, exige resolução e conserva a referência e as anotações', async () => {
  render(<Records {...props} section="issues" data={{ ...data, tickets:[ticket] }}/>);
  expect(screen.getByText('Prazo vencido')).toBeTruthy();
  click(/Editar Avaria/);
  change('Situação','closed');
  click('Salvar registro');
  expect(rpc).not.toHaveBeenCalled();
  change('Resolução','Ressarcimento confirmado');
  click('Salvar registro');
  const payload = await saved();
  expect(payload).toMatchObject({ id:'uuid', ref:'A1', state:'closed', notes:'Caixa aberta\nResolução — Ressarcimento confirmado' });
  expect(payload).not.toHaveProperty('at');
});

it('prioriza avaria, baixo giro e excesso sem repetir estoque compartilhado ou solicitar retirada', async () => {
  const second = { ...item, id:'MLB2:7', inventory:'INV2', available:80, details:{}, daily:1 };
  render(<Records {...props} section="withdrawals" admin={false} data={{ ...data,
    items:[item,{...item,id:'MLB3:'},second], sales:[
      { id:'MLB2:7', order:'1', day:'2026-12-08', qty:2, full:true, gross:null, fee:null },
    ] }}/>);
  expect(screen.getByRole('link').getAttribute('href')).toBe('https://www.mercadolivre.com.br/ajuda/15999');
  const rows = screen.getAllByRole('listitem');
  expect(rows.map(r => r.querySelector('strong')?.textContent)).toEqual(['Avaria · 2 un.','Baixo giro · 8 un.','Excesso · 50 un.']);
  fireEvent.click(within(rows[2]).getByRole('button'));
  expect(screen.getByText(/Registro interno/)).toBeTruthy();
  click('Salvar registro');
  expect(await saved()).toMatchObject({kind:'withdrawal',item:second.id,qty:50,state:'open'});
});

it('não presume ausência de vendas com histórico incompleto', () => {
  render(<Records {...props} section="withdrawals" data={{ ...data, since:'2026-12-12' }}/>);
  expect(screen.getByText(/Histórico insuficiente/)).toBeTruthy();
  expect(screen.queryByText(/Baixo giro ·/)).toBeNull();
});

it('envia as seis configurações nos limites aceitos pelo servidor', async () => {
  render(<Records {...props} section="settings" data={data}/>);
  change('Cobertura desejada','45');
  change('Período de vendas','90');
  change('Prazo de recebimento inicial (dias)','90');
  change('Margem de segurança (dias)','12');
  change('Dias sem venda','7');
  change('Alerta de permanência (dias)','366');
  click('Salvar configurações');
  expect(rpc).not.toHaveBeenCalled();
  change('Alerta de permanência (dias)','365');
  click('Salvar configurações');
  expect(await saved()).toEqual({days:45,period:90,lead:90,safety:12,idle:7,aging:365});
  expect(rpc.mock.calls[0][1].command).toBe('settings');
});

it('guarda centavos exatos e competência por SKU, mantendo o ID em nova tentativa', async () => {
  rpc.mockRejectedValueOnce(new Error('offline'));
  render(<Records {...props} section="costs" data={data}/>);
  click('Lançar custo');
  change('Produto (SKU)',item.id);
  change('Categoria','Armazenagem');
  change('Competência','2026-11-21');
  change('Valor (R$)','12,345');
  click('Salvar registro');
  expect(rpc).not.toHaveBeenCalled();
  change('Valor (R$)','12,35');
  click('Salvar registro');
  await screen.findByText(/Verifique a conexão/);
  expect(props.refresh).not.toHaveBeenCalled();
  click('Salvar registro');
  await waitFor(() => expect(props.refresh).toHaveBeenCalledTimes(1));
  expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
  expect(rpc.mock.calls[1][1]).toMatchObject({command:'record',payload:{
    item:item.id,kind:'cost',state:'open',category:'Armazenagem',value:1235,due:'2026-11-21',
  }});
});

it('desconsidera cancelados e permite cancelar somente custos válidos', async () => {
  const cost: Ticket = { ...ticket, kind:'cost', category:'Descarte', value:1099, qty:0 };
  render(<Records {...props} section="costs" data={{...data,tickets:[cost,{...cost,id:'old',state:'cancelled'}]}}/>);
  expect(screen.getByText(/Total válido.*10,99/)).toBeTruthy();
  click(/Editar Descarte/);
  change('Situação','cancelled');
  click('Confirmar cancelamento');
  expect(await saved()).toMatchObject({id:cost.id,state:'cancelled',value:1099});
});

it('exige gestão e administração para custos e configurações, e fecha o formulário ao trocar de conta', () => {
  const view = render(<Records {...props} data={data} section="issues"/>);
  click('Registrar divergência');
  view.rerender(<Records {...props} data={data} section="issues" account="another"/>);
  expect(screen.queryByRole('dialog')).toBeNull();
  for (const permissions of [{admin:false,manage:true},{admin:true,manage:false}]) {
    view.rerender(<Records {...props} {...permissions} data={data} section="costs"/>);
    expect(screen.queryByRole('button',{name:'Lançar custo'})).toBeNull();
    view.rerender(<Records {...props} {...permissions} data={data} section="settings"/>);
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  }
  view.rerender(<Records {...props} data={data} section="withdrawals" manage={false}/>);
  expect(screen.queryByRole('button')).toBeNull();
  expect(rpc).not.toHaveBeenCalled();
});
