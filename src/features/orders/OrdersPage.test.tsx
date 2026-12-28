import {dispatchGroups,dispatchSummary,type AgendaResult} from './dispatchAgenda';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import OrdersPage, { agendaBucket, agendaRefreshQueue, cachedAgenda, fiscalPages, labelState, localDay, type Order } from './OrdersPage';

const today=localDay(new Date());
const next=new Date(`${today}T12:00:00Z`);
next.setUTCDate(next.getUTCDate()+1);
const tomorrow=next.toISOString().slice(0,10);
const orders=[
  {id:'a',external_order_id:'101',channel:'ML',status:'paid',pack_id:'99',customer_name:'Ana'},
  {id:'b',external_order_id:'102',channel:'ML',status:'paid',customer_name:'Bia'},
  {id:'c',external_order_id:'103',channel:'ML',status:'paid',pack_id:'99',source:'snapshot'},
  {id:'d',external_order_id:'104',channel:'ML',status:'paid',customer_name:'Full'},
];
const invoke=vi.hoisted(()=>vi.fn());
const queue=vi.fn((_day:string)=>orders);
const coverage=vi.fn(()=>({missing_paid:2,insufficient_stock:1,unmapped_line:1}));
vi.mock('../../lib/supabase',()=>({supabase:{
  functions:{invoke},
  rpc:(name:string,args:Record<string,unknown>)=>name==='fiscal_day_queue'
    ?Promise.resolve({data:args.org_id==='first'&&args.result_offset===0?queue(String(args.dispatch_day)):[],error:null})
    :name==='fiscal_day_summary'?Promise.resolve({data:[{...coverage(),dispatched:0}],error:null})
    :Promise.resolve({data:{order:{currency:'BRL',total_minor:0},customer:null,items:[],payments:[],shipments:[],returns:[],refunds:[],notes:[],events:[]},error:null}),
  from:(table:string)=>({select:()=>({order(){return this},range(from:number){return Promise.resolve({data:table==='organizations'
    ?[{id:'first',name:'Loja A'}].slice(from,from+1):[],error:null})}})}),
}}));

afterEach(()=>{cleanup();vi.useRealTimers();invoke.mockReset();queue.mockReset();coverage.mockReset();for(const key of ['dispatch_at','shipment_status','logistic_type','agenda_checked_at'] as const)
  delete (orders[0] as Order)[key]});

it('separa prazos pelo dia de Brasília e mantém atrasados e sem prazo',()=>{
  expect(localDay('2026-12-22T01:00:00Z')).toBe('2026-12-21');
  expect(agendaBucket({orders:['1'],dispatchAt:`${today}T14:00:00-03:00`,labelAt:null,shipmentStatus:'ready_to_ship',shipmentSubstatus:'ready_to_print'},today)).toBe(today);
  expect(agendaBucket({orders:['1'],dispatchAt:`${today}T15:00:00-03:00`,labelAt:null,shipmentStatus:'ready_to_ship',shipmentSubstatus:'ready_to_print'},today)).toBe(today);
  expect(agendaBucket(undefined,today)).toBe('checking');
  expect(agendaBucket({orders:['1'],dispatchAt:'2020-01-01T10:00:00Z',labelAt:null,shipmentStatus:'ready_to_ship',shipmentSubstatus:null},today)).toBe('overdue');
  expect(agendaBucket({orders:['1'],dispatchAt:null,labelAt:null,shipmentStatus:'delivered',shipmentSubstatus:null},today)).toBe('completed');
  expect(agendaBucket({orders:['1'],dispatchAt:null,labelAt:null,shipmentStatus:'shipped',shipmentSubstatus:null},today)).toBe('completed');
  for(const date of [today,tomorrow,'2020-01-01'])for(const substatus of ['in_hub','picked_up','dropped_off'])
    expect(agendaBucket({orders:['1'],dispatchAt:`${date}T15:00:00-03:00`,labelAt:null,
      shipmentStatus:'ready_to_ship',shipmentSubstatus:substatus},today)).toBe('completed');
  expect(agendaBucket({orders:['1'],dispatchAt:`${today}T15:00:00-03:00`,labelAt:null,
    shipmentStatus:'ready_to_ship',shipmentSubstatus:'printed',orderStatus:'cancelled'},today)).toBe(today);
  expect(agendaBucket({orders:['1'],dispatchAt:`${tomorrow}T15:00:00-03:00`,labelAt:null,
    shipmentStatus:'cancelled',shipmentSubstatus:null},today)).toBe(tomorrow);
  expect(agendaBucket({orders:['1'],dispatchAt:null,labelAt:null,shipmentStatus:'ready_to_ship',shipmentSubstatus:'in_warehouse'},today)).toBe('excluded');
  expect(agendaBucket({orders:['1'],dispatchAt:null,labelAt:null,shipmentStatus:'ready_to_ship',shipmentSubstatus:'in_packing_list',logisticType:'fulfillment'},today)).toBe('excluded');
  expect(agendaBucket({orders:['1'],dispatchAt:null,labelAt:null,shipmentStatus:'delivered',shipmentSubstatus:null,logisticType:'fulfillment'},today)).toBe('excluded');
});

it('usa prazos salvos imediatamente e prioriza atualização de envios próximos',()=>{
  const now=new Date();
  const fresh=new Date(now.getTime()-60_000).toISOString();
  const stale=new Date(now.getTime()-20*60_000).toISOString();
  const due=new Date(now.getTime()-6*60_000).toISOString();
  const near=new Date(now.getTime()+60*60_000).toISOString();
  const later=new Date(now.getTime()+14*24*60*60_000).toISOString();
  const row=(id:string,extra:Partial<Order>):Order=>({id,external_order_id:id,channel:'ML',status:'paid',...extra});
  const cached=row('cached',{dispatch_at:near,shipment_status:'ready_to_ship',logistic_type:'drop_off',agenda_checked_at:fresh});
  expect(agendaBucket(cachedAgenda(cached),today)).toBe(localDay(near));
  expect(agendaBucket(cachedAgenda(row('cancelled-cache',{dispatch_at:near,agenda_checked_at:fresh,
    remote_order_status:'cancelled'})),today)).toBe(localDay(near));
  const queue=agendaRefreshQueue([
    row('later',{dispatch_at:later,logistic_type:'drop_off',agenda_checked_at:stale}),
    row('new',{}),
    row('near',{dispatch_at:near,logistic_type:'drop_off',agenda_checked_at:stale}),
    row('tomorrow',{dispatch_at:`${tomorrow}T15:00:00-03:00`,logistic_type:'drop_off',agenda_checked_at:due}),
    cached,
    row('full',{logistic_type:'fulfillment',agenda_checked_at:stale}),
    row('sent',{shipment_status:'shipped',logistic_type:'drop_off',agenda_checked_at:stale}),
    row('sent-old',{shipment_status:'delivered',logistic_type:'drop_off',agenda_checked_at:'2020-01-01T00:00:00Z'}),
    row('agency',{shipment_status:'ready_to_ship',shipment_substatus:'in_hub',logistic_type:'drop_off',agenda_checked_at:stale}),
    row('cancelled',{remote_order_status:'cancelled',agenda_checked_at:stale}),
  ],now);
  expect(queue.map(item=>item.id)).toEqual(['near','tomorrow','new']);
});

it('mostra o prazo salvo antes da resposta do Mercado Livre',async()=>{
  Object.assign(orders[0],{dispatch_at:`${today}T15:00:00-03:00`,shipment_status:'ready_to_ship',
    logistic_type:'drop_off',agenda_checked_at:new Date().toISOString()});
  invoke.mockImplementation(()=>new Promise(()=>{}));
  render(<OrdersPage/>);
  expect(await screen.findByRole('row',{name:/101.*Ana/})).toBeTruthy();
  expect(screen.getByRole('tab',{name:/Hoje 1/})).toBeTruthy();
});

it('mantém carrinhos e contas inteiros na mesma página de até 50 pedidos',()=>{
  const rows:Order[]=Array.from({length:48},(_,index)=>({id:`${index}`,external_order_id:`${index}`,marketplace_account_id:'a',channel:'ML',status:'paid'}));
  rows.push({id:'48',external_order_id:'48',marketplace_account_id:'a',pack_id:'99',channel:'ML',status:'paid'},
    {id:'49',external_order_id:'49',marketplace_account_id:'a',pack_id:'99',channel:'ML',status:'paid'},
    {id:'50',external_order_id:'50',marketplace_account_id:'b',channel:'ML',status:'paid'});
  const pages=fiscalPages(rows);
  expect(pages.map(page=>page.length)).toEqual([50,1]);
  expect(pages[0].slice(-2).map(row=>row.pack_id)).toEqual(['99','99']);
  expect(pages[1][0].marketplace_account_id).toBe('b');
});

it('traduz os estados reais da etiqueta sem confundir emissão com impressão',()=>{
  const base={orders:['1'],dispatchAt:null,labelAt:null,shipmentStatus:'ready_to_ship'};
  expect(labelState({...base,shipmentSubstatus:'ready_to_print'})).toBe('ready');
  expect(labelState({...base,shipmentSubstatus:'invoice_pending'})).toBe('invoice_pending');
  expect(labelState({...base,shipmentSubstatus:'printed'})).toBe('printed');
  expect(labelState({...base,shipmentStatus:'delivered',shipmentSubstatus:null})).toBe('sent');
  expect(labelState({...base,shipmentSubstatus:'in_hub'})).toBe('sent');
  expect(labelState(undefined)).toBe('unknown');
});

it('mostra no singular apenas a venda ainda sem diagnóstico',async()=>{
  coverage.mockReturnValueOnce({missing_paid:1,insufficient_stock:0,unmapped_line:0});
  invoke.mockResolvedValue({data:{results:[]},error:null});
  render(<OrdersPage/>);
  const notice=await screen.findByText(/1 venda paga no Mercado Livre continua na fila fiscal/);
  expect(notice.textContent).toContain('1 ainda sem diagnóstico');
  expect(notice.textContent).not.toMatch(/estoque|vínculo|0 /);
});

it('desconta os motivos conhecidos e só orienta sobre a pendência encontrada',async()=>{
  coverage.mockReturnValueOnce({missing_paid:5,insufficient_stock:3,unmapped_line:0});
  invoke.mockResolvedValue({data:{results:[]},error:null});
  render(<OrdersPage/>);
  const notice=await screen.findByText(/3 com estoque insuficiente/);
  expect(notice.textContent).toContain('2 ainda sem diagnóstico');
  expect(notice.textContent).not.toContain('vínculo');
});

it('oculta o aviso quando não há vendas pendentes de integração',async()=>{
  coverage.mockReturnValueOnce({missing_paid:0,insufficient_stock:0,unmapped_line:0});
  invoke.mockResolvedValue({data:null,error:Error('agenda_unavailable')});
  render(<OrdersPage/>);
  await screen.findByRole('alert');
  await waitFor(()=>expect(coverage).toHaveBeenCalledTimes(1));
  expect(screen.queryByText(/sem pedido integrado no ERP/)).toBeNull();
});

it('mostra os dias e consulta automaticamente o status das NF-e da página ativa',async()=>{
  queue.mockImplementation(day=>day===today?orders.filter(row=>row.id!=='b'):day===tomorrow?[orders[1]]:[]);
  invoke.mockImplementation((_name:string,{body}:{body:{action:string;orderIds:string[]}})=>Promise.resolve({error:null,data:{results:
    body.action==='agenda'?body.orderIds.map(id=>({orders:[id==='a'?'101':id==='b'?'102':id==='c'?'103':'104'],dispatchAt:`${id==='b'?tomorrow:today}T15:00:00-03:00`,
      labelAt:null,shipmentStatus:id==='d'?'delivered':'ready_to_ship',shipmentSubstatus:'ready_to_print',logisticType:id==='d'?'fulfillment':'drop_off'})):
      body.orderIds.map(id=>({orders:[id==='a'?'101':id==='b'?'102':id==='c'?'103':'104'],invoice:{status:id==='a'?'authorized':'pending',id:'1',number:1,series:'1',key:null,error:null}}))
  }}));
  render(<OrdersPage/>);
  expect(await screen.findByRole('region',{name:'Fila de emissão e envio'})).toBeTruthy();
  const notice=await screen.findByText(/2 vendas pagas no Mercado Livre continuam na fila fiscal sem pedido integrado no ERP/);
  expect(notice.textContent).toMatch(/1 com estoque insuficiente.*1 com produto sem vínculo/);
  expect(notice.textContent).not.toContain('sem diagnóstico');
  expect(notice.textContent).toMatch(/Confira o estoque local.*saldo disponível no ERP pode divergir.*Mercado Livre/);
  expect(notice.textContent).toContain('Confira o vínculo do produto');
  expect(notice.textContent).toContain('nova tentativa de integração automaticamente');
  expect(notice.textContent).toContain('não é o total de envios');
  expect(await screen.findByRole('row',{name:/101.*Ana/})).toBeTruthy();
  expect(await screen.findByRole('row',{name:/103.*Integração pendente no ERP/})).toBeTruthy();
  expect(screen.getAllByText('Integração pendente no ERP')).toHaveLength(1);
  expect(screen.queryByRole('row',{name:/104.*Full/})).toBeNull();
  expect(screen.queryByRole('tab',{name:/Full/})).toBeNull();
  await waitFor(()=>expect(screen.getByText(/Autorizada/)).toBeTruthy());
  expect(invoke).toHaveBeenCalledWith('mercado-livre-invoices',{body:{org:'first',action:'status',orderIds:['a','c']}});
  await userEvent.selectOptions(screen.getByLabelText('Situação da etiqueta'),'printed');
  expect(screen.queryByRole('row',{name:/101.*Ana/})).toBeNull();
  await userEvent.selectOptions(screen.getByLabelText('Situação da etiqueta'),'ready');
  expect(await screen.findByRole('row',{name:/101.*Ana/})).toBeTruthy();
  await userEvent.click(screen.getByLabelText('Selecionar pedido 101'));
  expect((screen.getByLabelText('Selecionar pedido 103') as HTMLInputElement).checked).toBe(true);
  await userEvent.click(screen.getByRole('button',{name:'Selecionar pedidos desta página'}));
  expect((screen.getByLabelText('Selecionar pedido 101') as HTMLInputElement).checked).toBe(true);
  expect(screen.getByRole('button',{name:'Baixar Etiquetas'})).toBeTruthy();
  expect(screen.queryByRole('button',{name:/^Baixar (etiquetas PDF|ZPL II)$/i})).toBeNull();
  expect(queue.mock.calls).toEqual([[today]]);
  await userEvent.click(screen.getByRole('tab',{name:'Amanhã'}));
  expect(await screen.findByRole('row',{name:/102.*Bia/})).toBeTruthy();
  await waitFor(()=>expect(screen.getByText(/Em processamento/)).toBeTruthy());
  expect(queue.mock.calls).toEqual([[today],[tomorrow]]);
  expect(screen.getByRole('tab',{selected:true}).textContent).toBe('Amanhã 1');
  expect(screen.queryByRole('button',{name:'Consultar NF-e'})).toBeNull();
});

it('avisa quando a consulta dos prazos falha em vez de mostrar dias vazios sem explicação',async()=>{
  invoke.mockResolvedValue({data:null,error:Error('agenda_unavailable')});
  render(<OrdersPage/>);
  expect(await screen.findByRole('alert')).toHaveProperty('textContent',expect.stringContaining('4 venda(s)'));
  expect(screen.queryByRole('tab',{name:/Sem prazo/})).toBeNull();
});

const advance=(ms:number)=>act(()=>vi.advanceTimersByTimeAsync(ms));
const refresh=()=>act(async()=>screen.getByRole('button',{name:'Atualizar'}).click());
const requests=()=>invoke.mock.calls.map(([,options])=>options.body);

async function partialRefresh(failure:'agenda'|'missing'|'summary'|'status'){
  vi.useFakeTimers({now:new Date(`${today}T12:00:00Z`)});
  queue.mockReturnValue(orders.slice(0,3));
  let manual=false;
  invoke.mockImplementation(async(_name,{body})=>{
    if(!manual&&failure==='status'&&body.action==='status'&&body.orderIds.length===1)
      await new Promise(resolve=>setTimeout(resolve,1_000));
    const results=body.orderIds.flatMap((id:string)=>{
      const external=orders.find(row=>row.id===id)!.external_order_id;
      if(body.action==='status')return [manual&&failure==='status'&&id==='b'
        ?{orders:[external],error:'Consulta indisponível'}:{orders:[external],invoice:{status:'authorized'}}];
      if(manual&&id==='b'){
        if(failure==='agenda')return [{orders:[external],error:'Prazo indisponível.'}];
        if(failure==='missing')return [];
      }
      return [{orders:[external],dispatchAt:`${today}T15:00:00-03:00`,shipmentStatus:'ready_to_ship',shipmentSubstatus:'printed'}];
    });
    return {data:{results}};
  });
  const view=render(<OrdersPage/>);
  await act(async()=>{});
  expect(screen.getByRole('tab',{name:'Hoje 2'})).toBeTruthy();
  // O filtro mantém os pedidos fora da consulta periódica da página visível.
  fireEvent.change(screen.getByLabelText('Situação da etiqueta'),{target:{value:'ready'}});
  if(failure==='summary')coverage.mockImplementationOnce(()=>{throw Error('summary_unavailable')});
  manual=true;
  await refresh();
  manual=false;
  expect(screen.getByText(/Atualização parcial/).textContent).toContain('1 minuto');
  expect(screen.getByRole('tab',{name:'Hoje 2'})).toBeTruthy();
  expect(new Set(requests().map(body=>body.action))).toEqual(new Set(['agenda','status']));
  expect(queue.mock.calls).toEqual([[today],[today]]);
  invoke.mockClear();
  queue.mockClear();
  coverage.mockClear();
  return view;
}

it.each(['agenda','missing'] as const)('repete só o prazo com falha (%s) e o status pago, 60 s após cada erro',async failure=>{
  await partialRefresh(failure);
  const agenda={org:'first',action:'agenda',force:true,orderIds:['b']};
  invoke.mockImplementationOnce(async()=>{
    await new Promise(resolve=>setTimeout(resolve,5_000));
    return {error:Error('agenda_unavailable')};
  });
  await advance(59_999);
  expect(invoke).not.toHaveBeenCalled();
  expect(queue).not.toHaveBeenCalled();
  await advance(1);
  expect(requests()).toEqual([agenda]);
  await advance(5_000);
  expect(screen.getByText(/Atualização parcial/).textContent).toContain('1 minuto');
  expect(screen.getByRole('tab',{name:'Hoje 2'})).toBeTruthy();
  await advance(59_999);
  expect(requests()).toEqual([agenda]);
  expect(queue).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(requests()).toEqual([agenda,agenda,{org:'first',action:'status',orderIds:['b']}]);
  expect(screen.getByText(/Fila do dia atualizada/)).toBeTruthy();
  expect(screen.queryByText(/Atualização parcial/)).toBeNull();
  await advance(60_000);
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(queue).toHaveBeenCalledTimes(2);
  expect(coverage).toHaveBeenCalledTimes(2);
});

it('reconfere a agenda e depois a NF-e apenas do pedido cujo status falhou',async()=>{
  await partialRefresh('status');
  await advance(59_999);
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.queryByText(/Fila do dia atualizada/)).toBeNull();
  await advance(1);
  expect(requests()).toEqual([
    {org:'first',action:'agenda',force:true,orderIds:['b']},
    {org:'first',action:'status',orderIds:['b']},
  ]);
  expect(screen.queryByText(/Fila do dia atualizada/)).toBeNull();
  await advance(1_000);
  expect(screen.getByText(/Fila do dia atualizada/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Situação da etiqueta'),{target:{value:'printed'}});
  expect(screen.getByRole('row',{name:/102.*Bia.*Autorizada/})).toBeTruthy();
});

it('relê a fila do dia após falha no resumo e consulta apenas os pedidos novos',async()=>{
  await partialRefresh('summary');
  queue.mockReturnValue(orders);
  await advance(59_999);
  expect(invoke).not.toHaveBeenCalled();
  expect(queue).not.toHaveBeenCalled();
  await advance(1);
  expect(queue.mock.calls).toEqual([[today]]);
  expect(coverage).toHaveBeenCalledTimes(1);
  expect(requests()).toEqual([
    {org:'first',action:'agenda',force:true,orderIds:['d']},
    {org:'first',action:'status',orderIds:['d']},
  ]);
  expect(screen.getByRole('tab',{name:'Hoje 3'})).toBeTruthy();
  expect(screen.getByText(/Fila do dia atualizada/)).toBeTruthy();
});

it('pausa a retentativa ao trocar de dia e retoma só a pendência ao voltar',async()=>{
  await partialRefresh('agenda');
  queue.mockReturnValueOnce([]);
  await act(async()=>screen.getByRole('tab',{name:'Amanhã'}).click());
  expect(screen.queryByText(/Atualização parcial/)).toBeNull();
  await advance(60_000);
  expect(queue.mock.calls).toEqual([[tomorrow]]);
  expect(coverage).toHaveBeenCalledTimes(1);
  expect(invoke).not.toHaveBeenCalled();

  await act(async()=>screen.getByRole('tab',{name:'Hoje'}).click());
  expect(queue.mock.calls).toEqual([[tomorrow],[today]]);
  expect(coverage).toHaveBeenCalledTimes(2);
  expect(requests()).toEqual([
    {org:'first',action:'agenda',force:true,orderIds:['b']},
    {org:'first',action:'status',orderIds:['b']},
  ]);
  expect(screen.getByText(/Fila do dia atualizada/)).toBeTruthy();
});

it('cancela a nova tentativa ao desmontar a fila',async()=>{
  const view=await partialRefresh('agenda');
  view.unmount();
  await advance(60_000);
  expect(invoke).not.toHaveBeenCalled();
  expect(queue).not.toHaveBeenCalled();
});

it('agrupa os pacotes pendentes do dia sem somar atrasos antigos, Full, canceladas ou postadas',()=>{
  const rows:Order[]=[],agenda:Record<string,AgendaResult>={};
  function add(shipmentId:string,shipmentSubstatus:string,options:Partial<AgendaResult>={}){
    const id=String(rows.length);
    rows.push({id,external_order_id:id,channel:'ML',status:'paid',marketplace_account_id:'loja'});
    agenda[id]={orders:[id],shipmentId,dispatchAt:`${today}T15:00:00-03:00`,labelAt:null,
      shipmentStatus:'ready_to_ship',shipmentSubstatus,...options};
  }
  for(let i=0;i<291;i++)add(String(i%279),'printed');
  for(let i=0;i<3;i++)add('nf-'+i%2,'invoice_pending');
  expect(rows.length).toBe(294);
  for(let i=0;i<13;i++)add('c-'+i,'printed',{orderStatus:'cancelled'});
  add('atrasado','ready_to_print',{dispatchAt:'2020-01-01T15:00:00-03:00'});
  add('full','printed',{logisticType:'fulfillment'});
  add('postado','dropped_off');
  const {totals,byDay}=dispatchGroups(rows,agenda,today);
  const summary=dispatchSummary(byDay.get(today)!,agenda,today);
  expect(summary).toContain('NF-e para gerenciar (2)');
  expect(summary).toContain('Prontas para enviar (279)');
  expect(totals.get(today)?.size).toBe(281);
  expect(totals.has('cancelled')).toBe(false);
  expect(totals.has('overdue')).toBe(false);
});
