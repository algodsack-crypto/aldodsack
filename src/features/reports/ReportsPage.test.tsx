import { cleanup,fireEvent,render,screen } from '@testing-library/react';
import { afterEach,expect,test,vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import ReportsPage, { reportFileRows } from './ReportsPage';
import { DashboardCards } from '../dashboard/DashboardPage';
import { NotificationList } from '../notifications/NotificationCenter';
import { ManagerialExportError } from '../../lib/managerialXml';

const {rpc,downloadXml,revealXml}=vi.hoisted(()=>({rpc:vi.fn(),downloadXml:vi.fn(),revealXml:vi.fn()}));
vi.mock('../../lib/useOrganizationRole',()=>({useOrganizationRole:()=> 'manager'}));
vi.mock('../../lib/managerialXml',async importOriginal=>({...(await importOriginal<typeof import('../../lib/managerialXml')>()),
  downloadManagerialOrdersXml:downloadXml,revealManagerialOrdersXml:revealXml}));
vi.mock('../../lib/supabase',()=>({supabase:{rpc,from:()=>({select:()=>{let from=0;const builder={order:()=>builder,
  range:(start:number)=>{from=start;return builder;},then:(resolve:(value:{data:{id:string;name:string}[];error:null})=>void)=>
    Promise.resolve({data:from===0?[{id:'org',name:'Loja'}]:[],error:null}).then(resolve)};return builder;}})}}));

afterEach(()=>{cleanup();rpc.mockReset();downloadXml.mockReset();revealXml.mockReset()});

test('prepara colunas estáveis sem vazar metadados de paginação',()=>{
  expect(reportFileRows([{channel:'ML',orders:2,total_count:90}],['channel','orders'])).toEqual([{channel:'ML',orders:2}]);
});

test('exporta em XML todos os pedidos do período selecionado',async()=>{
  downloadXml.mockResolvedValue({filename:'pedidos-gerenciais.zip',path:null});
  rpc.mockImplementation(async(name:string)=>name==='report_sales'
    ? {data:[{period_date:'2026-12-07',channel:'ML',currency:'BRL',orders:1,total_count:1}],error:null}
    : {data:[{order_data:{external_order_id:'ML-1',channel:'ML',status:'paid',currency:'BRL',created_at:'2026-12-07T12:00:00Z',
      sales_recognized_at:'2026-12-07T12:05:00Z',subtotal_minor:1000,discount_minor:0,fee_minor:0,freight_minor:0,
      tax_minor:0,total_minor:1000,refunded_minor:0,customer:{name:null,email:null,phone:null},items:[],payments:[],refunds:[]},
      total_count:1}],error:null});
  render(<ReportsPage/>);
  const button=await screen.findByRole('button',{name:'Exportar XML gerencial (ZIP)'});await userEvent.click(button);
  expect(rpc).toHaveBeenCalledWith('export_sales_orders',expect.objectContaining({page_limit:500,page_offset:0}));
  expect(downloadXml).toHaveBeenCalledWith([expect.objectContaining({external_order_id:'ML-1'})],expect.objectContaining({channel:null}));
  expect(await screen.findByText('ZIP gerencial exportado com 1 arquivo XML.')).toBeTruthy();
});

test('permite localizar no Explorador o XML gerencial exportado',async()=>{
  downloadXml.mockResolvedValue({filename:'pedidos-gerenciais-2026-12-07-a-2026-12-17.zip',
    path:'C:\\Users\\Loja\\Downloads\\pedidos-gerenciais-2026-12-07-a-2026-12-17.zip'});
  rpc.mockImplementation(async(name:string)=>name==='report_sales'
    ? {data:[{period_date:'2026-12-07',channel:'ML',currency:'BRL',orders:1,total_count:1}],error:null}
    : {data:[{order_data:{external_order_id:'ML-1',channel:'ML',status:'paid',currency:'BRL',created_at:'2026-12-07T12:00:00Z',
      sales_recognized_at:'2026-12-07T12:05:00Z',subtotal_minor:1000,discount_minor:0,fee_minor:0,freight_minor:0,
      tax_minor:0,total_minor:1000,refunded_minor:0,customer:{name:null,email:null,phone:null},items:[],payments:[],refunds:[]},
      total_count:1}],error:null});
  render(<ReportsPage/>);
  await userEvent.click(await screen.findByRole('button',{name:'Exportar XML gerencial (ZIP)'}));
  await userEvent.click(await screen.findByRole('button',{name:'Mostrar arquivo na pasta'}));
  expect(revealXml).toHaveBeenCalledWith('C:\\Users\\Loja\\Downloads\\pedidos-gerenciais-2026-12-07-a-2026-12-17.zip');
});

test('impede duas exportações XML simultâneas',async()=>{
  let finish:(value:{filename:string;path:null})=>void=()=>{};
  downloadXml.mockReturnValue(new Promise(resolve=>{finish=resolve}));
  rpc.mockImplementation(async(name:string)=>name==='report_sales'
    ? {data:[{period_date:'2026-12-07',channel:'ML',currency:'BRL',orders:1,total_count:1}],error:null}
    : {data:[{order_data:{external_order_id:'ML-1',channel:'ML',status:'paid',currency:'BRL',created_at:'2026-12-07T12:00:00Z',
      sales_recognized_at:'2026-12-07T12:05:00Z',subtotal_minor:1000,discount_minor:0,fee_minor:0,freight_minor:0,
      tax_minor:0,total_minor:1000,refunded_minor:0,customer:{name:null,email:null,phone:null},items:[],payments:[],refunds:[]},
      total_count:1}],error:null});
  render(<ReportsPage/>);
  const button=await screen.findByRole('button',{name:'Exportar XML gerencial (ZIP)'}) as HTMLButtonElement;
  await userEvent.click(button);
  expect(button.disabled).toBe(true);
  finish({filename:'pedidos.zip',path:null});
  expect(await screen.findByText('ZIP gerencial exportado com 1 arquivo XML.')).toBeTruthy();
  expect(button.disabled).toBe(false);
});

test('mostra a etapa segura quando o gravador nativo falha',async()=>{
  downloadXml.mockRejectedValue(new ManagerialExportError('Não foi possível salvar o ZIP na pasta Downloads.'));
  rpc.mockImplementation(async(name:string)=>name==='report_sales'
    ? {data:[{period_date:'2026-12-07',channel:'ML',currency:'BRL',orders:1,total_count:1}],error:null}
    : {data:[{order_data:{external_order_id:'ML-1',channel:'ML',status:'paid',currency:'BRL',created_at:'2026-12-07T12:00:00Z',
      sales_recognized_at:'2026-12-07T12:05:00Z',subtotal_minor:1000,discount_minor:0,fee_minor:0,freight_minor:0,
      tax_minor:0,total_minor:1000,refunded_minor:0,customer:{name:null,email:null,phone:null},items:[],payments:[],refunds:[]},
      total_count:1}],error:null});
  render(<ReportsPage/>);
  await userEvent.click(await screen.findByRole('button',{name:'Exportar XML gerencial (ZIP)'}));
  expect(await screen.findByText('Não foi possível salvar o ZIP na pasta Downloads.')).toBeTruthy();
});

test('permite alterar estado e dispensar uma notificação',()=>{
  const onChange=vi.fn(); render(<NotificationList items={[{id:'1',severity:'warning',title:'Estoque baixo',message:'Repor agora'}]} onChange={onChange}/>);
  fireEvent.click(screen.getByRole('button',{name:'Marcar como lida'}));
  fireEvent.click(screen.getByRole('button',{name:'Dispensar'}));
  expect(onChange).toHaveBeenNthCalledWith(1,'1','read'); expect(onChange).toHaveBeenNthCalledWith(2,'1','dismissed');
});

test('exibe KPIs executivos em português',()=>{
  render(<DashboardCards summary={{currency:'BRL',orders:4,units:7,returned_units:2,net_units:5,gross_revenue_minor:12000,
    net_revenue_minor:11000,profit_minor:4000,stock_value_base_minor:90000,low_stock:2,out_of_stock:1,unmapped:3,integration_issues:1}}/>);
  expect(screen.getByText('Receita líquida')).toBeTruthy();
  expect(screen.getByText('Devolvidas')).toBeTruthy();
  expect(screen.getByText('Unidades líquidas')).toBeTruthy();
  expect(screen.getByText('Moeda dos indicadores financeiros: BRL')).toBeTruthy();
  expect(screen.getByText('Valor do estoque (moeda-base)')).toBeTruthy();
  expect(screen.getByText('Problemas de integração')).toBeTruthy();
});
