import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import App from '../../App';
import { addDay } from './dispatchAgenda';
import { FiscalWorkspace, localDay, type Order } from './OrdersPage';

const scope={organizationId:'first',userId:'user-a',role:'administrator'} as const;
const ana={id:'a',external_order_id:'101',channel:'ML',status:'paid',pack_id:'99',customer_name:'Ana'};
const bia={id:'b',external_order_id:'102',channel:'ML',status:'paid',customer_name:'Bia'};
const {rpc,invoke}=vi.hoisted(()=>({rpc:vi.fn(),invoke:vi.fn()}));
vi.mock('../auth/useSession',()=>({useSession:()=>({userId:'user-a'})}));
vi.mock('../home/HomePage',()=>({default:()=>null}));
vi.mock('../update/UpdateBanner',()=>({default:()=>null}));
vi.mock('../../lib/supabase',()=>({supabase:{rpc,functions:{invoke},from:(table:string)=>({
  select(){return this},order(){return this},eq(){return this},
  range:async(from:number)=>({data:from?[]:table==='organizations'?[{id:'first',name:'Loja'}]:
    [{organization_id:'first',business_role:'administrator'}],error:null})
})}}));

function mockQueue(orders:Order[]){
  rpc.mockImplementation((name:string,args:Record<string,unknown>)=>Promise.resolve({error:null,data:
    name==='fiscal_queue'?args.result_offset===0?orders:[]:
    name==='fiscal_queue_coverage'?[{missing_paid:2,insufficient_stock:1,unmapped_line:1}]:[]}));
}

beforeEach(()=>{
  mockQueue([ana,bia]);
  invoke.mockImplementation((_name:string,{body}:{body:{action:string;orderIds:string[]}})=>Promise.resolve({error:null,data:{results:
    body.orderIds.map(id=>{
      const orders=[id==='a'?'101':'102'];
      return body.action==='agenda'?{orders,dispatchAt:`${localDay(new Date())}T15:00:00-03:00`,labelAt:null,
        shipmentStatus:'ready_to_ship',shipmentSubstatus:'ready_to_print',logisticType:'drop_off'}:
        {orders,invoice:{status:id==='a'?'authorized':'pending',id:'1',number:1,series:'1',key:null,error:null}};
    })
  }}));
});
afterEach(()=>{cleanup();vi.useRealTimers();rpc.mockReset();invoke.mockReset()});

it('carrega a fila fiscal somente na primeira visita à Emissão de NF-e',async()=>{
  const {rerender}=render(<FiscalWorkspace {...scope} active={false}/>);
  expect(screen.queryByLabelText('Buscar pedido ou cliente')).toBeNull();
  expect(rpc).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();

  rerender(<FiscalWorkspace {...scope} active/>);
  expect(await screen.findByRole('row',{name:/101.*Ana.*Autorizada/})).toBeTruthy();
  expect(rpc).toHaveBeenCalledWith('fiscal_queue',expect.objectContaining({org_id:'first',result_offset:0}));
  expect(rpc).toHaveBeenCalledWith('fiscal_queue_coverage',{org_id:'first'});
  for(const action of ['agenda','status'])
    expect(invoke).toHaveBeenCalledWith('mercado-livre-invoices',{body:{org:'first',action,orderIds:['a','b']}});
});

it('volta imediatamente à fila filtrada sem consultar novamente fila, cobertura, agenda ou status',async()=>{
  const {rerender}=render(<FiscalWorkspace {...scope} active/>);
  expect(await screen.findByRole('row',{name:/102.*Bia.*Em processamento/})).toBeTruthy();
  await userEvent.type(screen.getByLabelText('Buscar pedido ou cliente'),'Ana');
  expect(screen.getByRole('row',{name:/101.*Ana.*Autorizada/})).toBeTruthy();
  expect(screen.queryByRole('row',{name:/102.*Bia/})).toBeNull();
  rpc.mockClear();
  invoke.mockClear();

  rerender(<FiscalWorkspace {...scope} active={false}/>);
  expect(screen.queryByRole('region',{name:'Fila de emissão e envio'})).toBeNull();
  rerender(<FiscalWorkspace {...scope} active/>);
  expect(screen.getByLabelText('Buscar pedido ou cliente')).toHaveProperty('value','Ana');
  expect(screen.getByRole('row',{name:/101.*Ana.*Autorizada/})).toBeTruthy();
  expect(screen.queryByRole('row',{name:/102.*Bia/})).toBeNull();
  expect(rpc).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it.each([
  {change:'organização',organizationId:'second',userId:scope.userId},
  {change:'usuário',organizationId:scope.organizationId,userId:'user-b'},
  {change:'perfil',organizationId:scope.organizationId,userId:scope.userId,role:'viewer' as const},
])('descarta a fila anterior ao trocar de $change',async({organizationId,userId,role=scope.role})=>{
  mockQueue([ana]);
  const {rerender}=render(<FiscalWorkspace {...scope} active/>);
  expect(await screen.findByRole('row',{name:/101.*Ana.*Autorizada/})).toBeTruthy();
  rpc.mockClear();
  mockQueue([bia]);

  rerender(<FiscalWorkspace {...scope} organizationId={organizationId} userId={userId} role={role} active/>);
  expect(screen.queryByText('Ana')).toBeNull();
  expect(await screen.findByRole('row',{name:/102.*Bia.*Em processamento/})).toBeTruthy();
  expect(screen.queryByText('Ana')).toBeNull();
  expect(rpc).toHaveBeenCalledWith('fiscal_queue',expect.objectContaining({org_id:organizationId,result_offset:0}));
});

it('mantém a consulta em andamento durante uma troca rápida de abas',async()=>{
  let finish!: (response:{data:Order[];error:null})=>void;
  rpc.mockReturnValueOnce(new Promise(resolve=>{finish=resolve}));
  const {rerender}=render(<FiscalWorkspace {...scope} active/>);
  rerender(<FiscalWorkspace {...scope} active={false}/>);
  rerender(<FiscalWorkspace {...scope} active/>);
  expect(rpc).toHaveBeenCalledTimes(1);
  finish({data:[ana],error:null});
  expect(await screen.findByRole('row',{name:/101.*Ana.*Autorizada/})).toBeTruthy();
  expect(rpc).toHaveBeenCalledTimes(3);
  expect(rpc).toHaveBeenCalledWith('fiscal_dispatched_counts',{org_id:'first'});
});

it('pausa ao sair, consulta apenas o status após um minuto e preserva o prazo original da fila',async()=>{
  vi.useFakeTimers({now:new Date('2026-12-23T14:00:00Z')});
  const {rerender}=render(<FiscalWorkspace {...scope} active/>);
  await act(async()=>{});
  rpc.mockClear();
  invoke.mockClear();
  rerender(<FiscalWorkspace {...scope} active={false}/>);
  await act(()=>vi.advanceTimersByTimeAsync(120_000));
  expect(rpc).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();

  await act(async()=>rerender(<FiscalWorkspace {...scope} active/>));
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke.mock.calls[0][1].body.action).toBe('status');
  await act(()=>vi.advanceTimersByTimeAsync(179_999));
  expect(rpc).not.toHaveBeenCalled();
  mockQueue([bia]);
  await act(()=>vi.advanceTimersByTimeAsync(1));
  expect(rpc).toHaveBeenCalledTimes(3);
  expect(rpc).toHaveBeenCalledWith('fiscal_dispatched_counts',{org_id:'first'});
  expect(screen.queryByText('Ana')).toBeNull();
  expect(screen.getByText('Bia')).toBeTruthy();
});

it('mostra os pedidos salvos durante uma atualização vencida e em caso de erro de rede',async()=>{
  vi.useFakeTimers({now:new Date('2026-12-23T14:00:00Z')});
  const {rerender}=render(<FiscalWorkspace {...scope} active/>);
  await act(async()=>{});
  rerender(<FiscalWorkspace {...scope} active={false}/>);
  rpc.mockClear();
  invoke.mockClear();
  await act(()=>vi.advanceTimersByTimeAsync(15*60_000));
  expect(rpc).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();

  let fail!: (error:Error)=>void;
  rpc.mockReturnValueOnce(new Promise((_,reject)=>{fail=reject}));
  rerender(<FiscalWorkspace {...scope} active/>);
  expect(screen.getByText('Ana')).toBeTruthy();
  expect(screen.queryByText(/Carregando vendas/)).toBeNull();
  expect(rpc).toHaveBeenCalledTimes(1);
  await act(async()=>fail(new Error('offline')));
  expect(screen.getByRole('alert').textContent).toContain('últimos pedidos');
  expect(screen.getByText('Ana')).toBeTruthy();
  await act(()=>vi.advanceTimersByTimeAsync(5*60_000));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Ana')).toBeTruthy();
});

it('preserva dia, etiqueta e página ao navegar pelo menu do ERP',async()=>{
  const tomorrow=addDay(localDay(new Date()),1);
  mockQueue(Array.from({length:51},(_,index)=>({...bia,id:String(index),external_order_id:String(500+index),
    dispatch_at:`${tomorrow}T15:00:00-03:00`,shipment_status:'ready_to_ship',shipment_substatus:'ready_to_print',
    logistic_type:'drop_off',agenda_checked_at:new Date().toISOString()})));
  render(<App/>);
  await screen.findByText('Loja');
  const open=()=>userEvent.click(screen.getByRole('button',{name:'Emissão de NF-e'}));
  await open();
  await userEvent.click(await screen.findByRole('tab',{name:'Amanhã 51'}));
  await userEvent.selectOptions(screen.getByLabelText('Situação da etiqueta'),'ready');
  await userEvent.click(screen.getByRole('button',{name:'Próxima'}));
  expect(screen.getByText('550')).toBeTruthy();
  await userEvent.click(screen.getByRole('button',{name:'Início'}));
  expect(screen.queryByText('550')).toBeNull();
  rpc.mockClear();
  invoke.mockClear();
  await open();
  expect(screen.getByRole('tab',{selected:true}).textContent).toBe('Amanhã 51');
  expect(screen.getByLabelText('Situação da etiqueta')).toHaveProperty('value','ready');
  expect(screen.getByText('Página 2 de 2')).toBeTruthy();
  expect(screen.getByText('550')).toBeTruthy();
  expect(rpc).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it.each([10_000,310_000])('retoma os lotes sem duplicar consultas após %i ms fora da tela',async delay=>{
  vi.useFakeTimers({now:new Date('2026-12-23T14:00:00Z')});
  mockQueue(Array.from({length:151},(_,i)=>({...bia,id:String(i),external_order_id:String(i)})));
  let finish!: ()=>void;
  const gate=new Promise<void>(resolve=>{finish=resolve});
  invoke.mockImplementation(async(_name,{body})=>{
    await gate;
    return {data:{results:body.orderIds.map((id:string)=>({orders:[id],shipmentStatus:'shipped'}))}};
  });
  const {rerender}=render(<FiscalWorkspace {...scope} active/>);
  await act(async()=>{});
  expect(invoke).toHaveBeenCalledTimes(3);
  rerender(<FiscalWorkspace {...scope} active={false}/>);
  await act(async()=>finish());
  expect(invoke).toHaveBeenCalledTimes(3);
  await act(()=>vi.advanceTimersByTimeAsync(delay));
  if(delay>300_000)mockQueue([{...bia,id:'150',external_order_id:'150'}]);
  await act(async()=>rerender(<FiscalWorkspace {...scope} active/>));
  expect(invoke).toHaveBeenCalledTimes(4);
  expect(invoke.mock.calls[3][1].body.orderIds).toEqual(['150']);
  expect(screen.queryByRole('tab',{name:/Enviados/})).toBeNull();
  expect(screen.getByRole('tab',{name:'Hoje 0'})).toBeTruthy();
});

it('tenta novamente depois de uma consulta que não respondeu',async()=>{
  vi.useFakeTimers({now:new Date('2026-12-23T14:00:00Z')});
  rpc.mockReturnValueOnce(new Promise(()=>{}));
  const {rerender}=render(<FiscalWorkspace {...scope} active/>);
  rerender(<FiscalWorkspace {...scope} active={false}/>);
  await act(()=>vi.advanceTimersByTimeAsync(310_000));
  await act(async()=>rerender(<FiscalWorkspace {...scope} active/>));
  expect(screen.getByText('Ana')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('não troca uma autorização por uma resposta automática anterior à emissão',async()=>{
  mockQueue([{...ana,dispatch_at:`${localDay(new Date())}T15:00:00-03:00`,shipment_status:'ready_to_ship',
    logistic_type:'drop_off',agenda_checked_at:new Date().toISOString()}]);
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(true);
  let finish!: ()=>void;
  invoke.mockReturnValueOnce(new Promise(resolve=>{
    finish=()=>resolve({data:{results:[{orders:['101'],invoice:null}]}});
  }));
  try{
    render(<FiscalWorkspace {...scope} active/>);
    await userEvent.click(await screen.findByLabelText('Selecionar pedido 101'));
    await userEvent.click(screen.getByRole('button',{name:'Emitir NF-e selecionadas'}));
    expect(await screen.findByText(/Autorizada/)).toBeTruthy();
    await act(async()=>finish());
    expect(screen.getByText(/Autorizada/)).toBeTruthy();
  }finally{confirm.mockRestore()}
});

it('encontra o pacote pelo envio, carrinho e pedido, mantendo todos os itens e bloqueando canceladas',async()=>{
  const cached={dispatch_at:`${localDay(new Date())}T15:00:00-03:00`,shipment_status:'ready_to_ship',
    shipment_substatus:'invoice_pending',logistic_type:'xd_drop_off',agenda_checked_at:new Date().toISOString()};
  mockQueue([{...ana,...cached,shipment_id:'48800000001',pack_id:'2000000000000001'},
    {...bia,...cached,shipment_id:'48800000001',pack_id:'2000000000000001'},
    {...cached,id:'c',channel:'ML',status:'cancelled',remote_order_status:'cancelled',external_order_id:'103',
      shipment_id:'48800000002',sla_checked_at:new Date().toISOString()}]);
  render(<FiscalWorkspace {...scope} active/>);
  expect(await screen.findByRole('tab',{name:'Hoje 1'})).toBeTruthy();
  expect(screen.queryByRole('tab',{name:/Canceladas/})).toBeNull();
  expect(screen.queryByLabelText('Selecionar pedido 103')).toBeNull();
  const search=screen.getByLabelText('Buscar pedido ou cliente');
  for(const number of ['#48800000001','2000000000000001','101']){
    await userEvent.clear(search);
    await userEvent.type(search,number);
    expect(screen.getByText('Ana')).toBeTruthy();
    expect(screen.getByText('Bia')).toBeTruthy();
    expect(screen.queryByText('Venda cancelada')).toBeNull();
  }
});

it('Atualizar busca vendas do canal, lê a fila inteira com cursor e força prazos e notas fora da página',async()=>{
  mockQueue([]);
  render(<FiscalWorkspace {...scope} active/>);
  await screen.findByText('Nenhuma venda do Mercado Livre.');
  const rows=Array.from({length:501},(_,i)=>({...bia,id:String(i),external_order_id:String(i+100),
    queue_cursor:'cursor-'+i,agenda_checked_at:new Date().toISOString(),logistic_type:'xd_drop_off',
    shipment_status:'ready_to_ship',dispatch_at:`${localDay(new Date())}T15:00:00-03:00`}));
  rpc.mockImplementation(async(name,{result_after})=>({data:name==='fiscal_queue'?
    result_after==='cursor-499'?rows.slice(500):rows.slice(0,500):[]}));
  invoke.mockImplementation(async(_name,{body})=>{
    if(body.action==='accounts')return {data:{accountIds:['store'],through:Date.now()}};
    if(body.action==='discover')return {data:{count:0}};
    return {data:{results:body.orderIds.map((id:string)=>({orders:[String(Number(id)+100)],
      dispatchAt:rows[0].dispatch_at,shipmentStatus:'ready_to_ship',shipmentSubstatus:'printed'}))}};
  });
  await userEvent.click(screen.getByRole('button',{name:'Atualizar'}));
  await screen.findByText(/Fila do período atualizada/);
  expect(screen.getByRole('tab',{name:'Hoje 501'})).toBeTruthy();
  const requests=invoke.mock.calls.map(([,options])=>options.body);
  expect(requests.filter(r=>r.action==='discover')).toHaveLength(1);
  expect(requests.filter(r=>r.action==='agenda'&&r.force).flatMap(r=>r.orderIds)).toHaveLength(501);
  expect(requests.some(r=>r.action==='status'&&r.orderIds.includes('500'))).toBe(true);
  expect(requests.some(r=>r.action==='emit'||r.action==='label')).toBe(false);
  expect(rpc).toHaveBeenCalledWith('fiscal_queue',expect.objectContaining({result_after:'cursor-499'}));
});

it('restringe as consultas automáticas e manuais aos oito dias de Brasília, inclusive após mudança do prazo',async()=>{
  vi.useFakeTimers({now:new Date('2026-12-28T13:00:00Z')});
  const queue=[
    {dispatch_at:'2026-12-27T02:59:59Z'},
    {dispatch_at:'2026-12-27T03:00:00Z'},
    {dispatch_at:'2026-12-28T18:00:00Z'},
    {dispatch_at:'2027-01-04T02:59:59Z'},
    {dispatch_at:'2027-01-04T03:00:00Z'},
    {shipment_status:'shipped'},{shipment_substatus:'in_hub'},{remote_order_status:'cancelled'},
    {shipment_status:'cancelled'},{logistic_type:'fulfillment'},{status:'cancelled'},
    {dispatch_at:null},{dispatch_at:null,created_at:'2026-12-27T20:00:00Z'},
  ].map((extra,index)=>({...bia,id:String(index),external_order_id:String(index+100),
    created_at:'2026-11-01T15:00:00Z',dispatch_at:'2026-12-28T18:00:00Z',
    shipment_status:'ready_to_ship',logistic_type:'drop_off',...extra}));
  mockQueue(queue);
  invoke.mockImplementation(async(_name,{body})=>{
    if(body.action==='accounts')return {data:{accountIds:['store'],through:Date.now()}};
    if(body.action==='discover')return {data:{count:0}};
    return {data:{results:body.orderIds.map((id:string)=>({orders:[String(Number(id)+100)],invoice:null,
      dispatchAt:id==='12'?'2027-01-10T18:00:00Z':queue[Number(id)].dispatch_at,
      shipmentStatus:body.force&&id==='2'?'shipped':'ready_to_ship',shipmentSubstatus:'printed'}))}};
  });
  render(<FiscalWorkspace {...scope} active/>);
  await act(async()=>{});
  expect(screen.getAllByRole('tab').map(tab=>tab.textContent)).toEqual([
    'Ontem 1','Hoje 1','Amanhã 0','30/12 0','31/12 0','01/01 0','02/01 0','03/01 1',
  ]);
  const ids=(action:string)=>invoke.mock.calls.filter(([,o])=>o.body.action===action).flatMap(([,o])=>o.body.orderIds);
  expect(ids('agenda').sort()).toEqual(['1','12','2','3']);
  expect(ids('status')).toEqual(['2']);
  invoke.mockClear();
  await act(async()=>screen.getByRole('button',{name:'Atualizar'}).click());
  expect(ids('agenda').sort()).toEqual(['1','12','2','3']);
  expect(ids('status').sort()).toEqual(['1','3']);
  expect(screen.getByRole('tab',{name:'Hoje 0'})).toBeTruthy();
});

it('move a janela à meia-noite de Brasília sem reabrir a aba',async()=>{
  vi.useFakeTimers({now:new Date('2027-01-01T02:59:20Z')});
  render(<FiscalWorkspace {...scope} active/>);
  await act(async()=>{});
  expect(screen.getByRole('tab',{name:'06/01 0'})).toBeTruthy();
  rpc.mockClear();
  await act(()=>vi.advanceTimersByTimeAsync(60_000));
  expect(screen.getByRole('tab',{name:'07/01 0'})).toBeTruthy();
  expect(screen.getByRole('tab',{selected:true}).textContent).toBe('Hoje 2');
  expect(rpc).toHaveBeenCalledWith('fiscal_queue',expect.anything());
});

it('separa o total de envios das pendências sem trazer os despachados para a impressão',async()=>{
  const today=localDay(new Date());
  const rows=[ana,bia].map(row=>({...row,shipment_id:'48836433070',dispatch_at:today+'T15:00:00-03:00',
    agenda_checked_at:new Date().toISOString(),shipment_status:'ready_to_ship',shipment_substatus:'invoice_pending',logistic_type:'drop_off'}));
  rpc.mockImplementation(async name=>({data:name==='fiscal_queue'?rows:name==='fiscal_dispatched_counts'?
    [{dispatch_day:today,dispatched:280},{dispatch_day:addDay(today,-1),dispatched:8}]:[]}));
  render(<FiscalWorkspace {...scope} active/>);
  expect(await screen.findByText(/281 envios no total · 280 já despachados · 1 pendente$/)).toBeTruthy();
  expect(screen.getByRole('tab',{name:'Hoje 1'})).toBeTruthy();
  expect(screen.getByRole('button',{name:'Imprimir etiquetas'})).toHaveProperty('disabled',true);
  await userEvent.click(screen.getByRole('tab',{name:'Ontem 0'}));
  expect(screen.getByText(/8 envios no total · 8 já despachados · 0 pendentes$/)).toBeTruthy();
  expect(rpc.mock.calls.filter(([name])=>name==='fiscal_dispatched_counts')).toHaveLength(1);
});
