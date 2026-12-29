import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { downloadSpreadsheet } from '../../lib/spreadsheet';
import { canPerform, type BusinessRole } from '../../lib/permissions';
import { fiscalRead, useFiscalPoll } from './useFiscalPoll';
import OrganizationScope from '../organizations/OrganizationScope';
import OrderDetails from './OrderDetails';
import PageHeader from '../../components/PageHeader';
import Surface from '../../components/Surface';

import DispatchPreview from './DispatchPreview';
import { useDispatchPrint } from './useDispatchPrint';
import { readFiscalQueue } from './fiscalSync';
import { dispatchWindow, pendingDay, dispatchGroups, dispatchSummary, searchSales, isCancelled, saleKey, addDay, agendaBucket, agendaRefreshQueue, cachedAgenda, labelState, labelStateNames, localDay, zone,
  type AgendaResult, type LabelState, type Order } from './dispatchAgenda';
export { agendaBucket, agendaRefreshQueue, cachedAgenda, labelState, localDay, type Order } from './dispatchAgenda';

export type OrderFilters={dateFrom:string;dateTo:string;customer:string;sku:string;channel:string;status:string;limit:number};
type InvoiceResult={orders:string[];invoice?:{status:string;id:string;number:number|null;series:string|null;key:string|null;error:string|null}|null;
  error?:string;source?:string};
type FiscalCoverage={missing_paid:number;insufficient_stock:number;unmapped_line:number};
function CoverageNotice({missing_paid,insufficient_stock,unmapped_line}:FiscalCoverage){
  const remaining=missing_paid-insufficient_stock-unmapped_line;
  const reasons=[
    insufficient_stock>0&&`${insufficient_stock} com estoque insuficiente`,
    unmapped_line>0&&`${unmapped_line} com produto sem vínculo`,
    remaining>0&&`${remaining} ainda sem diagnóstico`,
  ].filter(Boolean).join(' · ');
  return <p role="status">Neste dia, {missing_paid} {missing_paid===1?'venda paga no Mercado Livre continua':'vendas pagas no Mercado Livre continuam'} na fila fiscal sem pedido integrado no ERP.
    {' '}Essa contagem não é o total de envios.
    <br/>{reasons}.
    {insufficient_stock>0&&' Confira o estoque local. O saldo disponível no ERP pode divergir do Mercado Livre e mudar entre a venda e a integração.'}
    {unmapped_line>0&&' Confira o vínculo do produto com o anúncio.'}
    {' '}A cada cinco minutos, o sistema verifica as pendências e faz uma nova tentativa de integração automaticamente
    {insufficient_stock||unmapped_line?' assim que os dados locais permitirem.':'.'}</p>;
}
const invoiceLabels:Record<string,string>={authorized:'Autorizada',pending:'Em processamento',rejected:'Rejeitada',cancelled:'Cancelada'};
function invoiceSummary(result?:InvoiceResult){
  if(result?.error)return result.error;
  const invoice=result?.invoice;
  if(!invoice)return result?'Não emitida':'Verificando…';
  return invoice.error??`${invoiceLabels[invoice.status]??invoice.status}${invoice.number?` · nº ${invoice.number}`:''}`;
}
async function invoiceRequestError(problem:unknown){
  const context=(problem as {context?:Response})?.context;
  const code=context instanceof Response?(await context.json().catch(()=>({})))?.error:null;
  if(code==='select_all_pack_orders')return 'Selecione todos os pedidos do mesmo carrinho para emitir uma única NF-e.';
  if(code==='order_cancelled')return 'Venda cancelada. Não envie o pacote. Atualize a fila fiscal.';
  if(code==='select_one_account')return 'Selecione pedidos de uma única conta do Mercado Livre.';
  if(code==='reconnect_required')return 'Reconecte a conta do Mercado Livre em Integrações.';
  if(code==='invoice_access_denied')return 'O Mercado Livre negou acesso à consulta fiscal (HTTP 403). Confirme a liberação da API Fiscal para esta aplicação.';
  return 'Não foi possível concluir. Confira a conexão e os pedidos selecionados.';
}
export function filterOrders(orders:Order[],query:string,channel:string,status:string){const term=query.trim().toLocaleLowerCase('pt-BR');
  return orders.filter(row=>(!channel||row.channel===channel)&&(!status||row.status===status)&&(!term||row.external_order_id.toLocaleLowerCase('pt-BR').includes(term)))}
export function buildOrderSearchArgs(org:string,filters:OrderFilters){const iso=(value:string)=>value?new Date(`${value}T00:00:00Z`).toISOString():null;
  return {org_id:org,date_from:iso(filters.dateFrom),date_to:iso(filters.dateTo),customer_query:filters.customer.trim()||null,
    sku_query:filters.sku.trim()||null,channel_filter:filters.channel||null,status_filter:filters.status||null,
    result_limit:Math.max(1,Math.min(500,filters.limit))};}
export function orderExportRows(orders:Order[]){return orders.map(row=>({pedido:row.external_order_id,canal:row.channel,situacao:row.status,
  cliente:row.customer_name??'',moeda:row.currency??'',total_minor:row.total_minor??0,
  criado_em:row.created_at?new Date(row.created_at).toISOString():''}));}

const batch=<T,>(rows:T[],size:number)=>Array.from({length:Math.ceil(rows.length/size)},(_,index)=>rows.slice(index*size,(index+1)*size));
export function fiscalPages(rows:Order[]){
  const packs=new Map<string,Order[]>();
  for(const row of rows){const key=`${row.marketplace_account_id}:${row.pack_id?`pack:${row.pack_id}`:`order:${row.id}`}`;
    if(!packs.has(key))packs.set(key,[]);packs.get(key)!.push(row);}
  const pages:Order[][]=[];let page:Order[]=[];
  for(const pack of packs.values()){
    if(page.length&&(page.length+pack.length>50||page[0].marketplace_account_id!==pack[0].marketplace_account_id)){
      pages.push(page);page=[];}
    page.push(...pack);
  }
  if(page.length)pages.push(page);
  return pages;
}
function accountBatches(rows:Order[]){const groups:Order[][]=[];
  for(const row of rows){const last=groups.at(-1);
    if(!last||last.length===50||last[0].marketplace_account_id!==row.marketplace_account_id)groups.push([row]);
    else last.push(row);}
  return groups;}

type WorkspaceProps={active:boolean;organizationId:string;userId:string;role:BusinessRole};
export function FiscalWorkspace({active,organizationId,userId,role}:WorkspaceProps){
  if(!organizationId||!canPerform(role,'orders','read'))return null;
  return <OrderList key={JSON.stringify([userId,organizationId,role])} organizationId={organizationId} active={active}/>;
}

export default function OrdersPage(){
  return <OrganizationScope>{organizationId=><OrderList key={organizationId} organizationId={organizationId} active/>}</OrganizationScope>;
}
function OrderList({organizationId,active}:{organizationId:string;active:boolean}){
  const [today,setToday]=useState(()=>localDay(new Date()));
  const [day,setDay]=useState('');
  const [visited,setVisited]=useState<string[]>([]);
  useEffect(()=>{
    if(!active)return;
    setToday(localDay(new Date()));
    const timer=setInterval(()=>setToday(localDay(new Date())),60_000);
    return()=>clearInterval(timer);
  },[active]);
  const days=dispatchWindow(today);
  const selected=days.includes(day)?day:today;
  function selectDay(value:string){
    setVisited(previous=>days.filter(date=>previous.includes(date)||date===selected));
    setDay(value===today?'':value);
  }
  // Only mount dates the operator has visited. Hidden dates retain their cache and pause polling.
  return days.filter(date=>date===selected||visited.includes(date)).map(date=>
    <DailyQueue key={date} organizationId={organizationId} today={today} chosenDay={date}
      active={active&&date===selected} selectDay={selectDay}/>);
}

type DailyProps={organizationId:string;today:string;chosenDay:string;active:boolean;selectDay:(value:string)=>void};
function DailyQueue({organizationId,today,chosenDay,active,selectDay}:DailyProps){
  const [orders,setOrders]=useState<Order[]>([]); const [message,setMessage]=useState<string>();
  const [dispatched,setDispatched]=useState<number>();
  const [queueError,setQueueError]=useState(false);
  const [coverage,setCoverage]=useState<FiscalCoverage|null>(null);
  const [selected,setSelected]=useState<string[]>([]),[invoiceResults,setInvoiceResults]=useState<Record<string,InvoiceResult>>({});
  const [agenda,setAgenda]=useState<Record<string,AgendaResult>>({}),[agendaProgress,setAgendaProgress]=useState(0);
  const [agendaTotal,setAgendaTotal]=useState(0);
  const [invoiceMessage,setInvoiceMessage]=useState(''),[invoiceBusy,setInvoiceBusy]=useState(false);
  const [query,setQuery]=useState(''),[labelFilter,setLabelFilter]=useState<LabelState|''>('');
  const [page,setPage]=useState(0);
  const loadingQueue=useRef(false);
  const automaticRows=useRef<Order[] | undefined>(undefined);
  const [refreshId,setRefreshId]=useState(0);
  const [refreshText,setRefreshText]=useState('');
  const [refreshResult,setRefreshResult]=useState('');
  const checkingDay=useRef(false);
  const retry=useRef<{day:string;ids:Set<string>;nextPass:number}|null>(null);
  const partial=refreshResult==='partial';
  const refreshing=!!refreshText;
  function refreshAll(){
    if(checkingDay.current||invoiceBusy)return;
    checkingDay.current=true;
    retry.current=null;
    invoiceRevision.current++;
    setSelected([]);
    setInvoiceMessage('');
    setRefreshResult('');
    setRefreshText('Consultando o Mercado Livre…');
    setRefreshId(value=>value+1);
  }
  const invoiceRevision=useRef(0);
  const checked=useRef(new Set<string>());

  async function readSummary(current:()=>boolean){
    try{
      const {data,error}=await fiscalRead(supabase!.rpc('fiscal_day_summary',{org_id:organizationId,dispatch_day:chosenDay}));
      if(error||!Array.isArray(data))return false;
      if(current()){
        const row=data[0];
        setCoverage({missing_paid:Number(row?.missing_paid??0),insufficient_stock:Number(row?.insufficient_stock??0),
          unmapped_line:Number(row?.unmapped_line??0)});
        setDispatched(Number(row?.dispatched??0));
      }
      return true;
    }catch{return false}
  }

  useFiscalPoll(active,`${today}:${refreshId}`,5*60_000,async (current,visibleNow)=>{
    if(!supabase)return;
    const previous=retry.current;
    if(previous&&(invoiceBusy||printing.busy))return 'retry';
    const force=checkingDay.current||!!previous;
    const failedIds=new Set<string>();
    const newPass=!previous||previous.day!==today||Date.now()>=previous.nextPass;
    const nextPass=newPass?Date.now()+5*60_000:previous.nextPass;
    function retryLater(){
      retry.current={day:today,ids:failedIds,nextPass};
      setRefreshResult('partial');
      return 'retry' as const;
    }
    if(previous){
      checkingDay.current=true;
      invoiceRevision.current++;
      setRefreshResult('');
      setRefreshText('Repetindo as consultas pendentes…');
    }
    loadingQueue.current=true;
    try{
      // Re-read the local queue to exclude cancelled or dispatched sales. Keep
      // successful marketplace checks until the next five-minute pass.
      const rows=await readFiscalQueue(organizationId,chosenDay,()=>current()&&visibleNow());
      if(!current())return;
      if(!visibleNow()||!rows){
        if(force)retry.current={day:today,ids:previous?.ids??new Set(),nextPass:0};
        return 'resume';
      }
      if(newPass)checked.current.clear();
      else for(const id of previous.ids)checked.current.delete(id);
      setAgendaTotal(0);
      setAgenda(previous=>{
        const next:Record<string,AgendaResult>={};
        for(const row of rows){
          const result=cachedAgenda(row)??previous[row.id];
          if(result)next[row.id]=result;
        }
        return next;
      });
      setDispatched(undefined);
      setOrders(rows);
      automaticRows.current=force?undefined:rows;
      setMessage(rows.length?'':'Nenhuma venda do Mercado Livre.');
      setQueueError(false);
      if(force){
        setRefreshText('Conferindo prazos, etiquetas e notas do dia…');
        await checkDeadlines(rows,current,visibleNow,failedIds);
        if(!current())return;
        if(!visibleNow()){
          retry.current={day:today,ids:failedIds,nextPass};
          return 'resume';
        }
        const complete=await readSummary(current);
        if(!current())return;
        if(failedIds.size||!complete)return retryLater();
        retry.current=null;
        setRefreshResult('Fila do dia atualizada às '+new Date().toLocaleTimeString('pt-BR',{timeZone:zone})+'.');
      }
    }catch{
      if(current()){
        setQueueError(true);
        setMessage('');
        setOrders(previous=>previous.slice());
        if(force){
          for(const id of previous?.ids??[])failedIds.add(id);
          if(newPass)checked.current.clear();
          return retryLater();
        }
      }
    }finally{
      if(current()){
        loadingQueue.current=false;
        if(force){checkingDay.current=false;setRefreshText('');}
      }
    }
  });

  const pass=useMemo(()=>({orders,refreshId}),[orders,refreshId]);
  useFiscalPoll(active&&!queueError&&message!==undefined,pass,0,async (current,visibleNow)=>{
    if(checkingDay.current||automaticRows.current!==orders)return;
    const result=await checkDeadlines(orders,current,visibleNow);
    if(result==='resume'||!visibleNow())return 'resume';
    if(current()&&visibleNow()&&!loadingQueue.current&&!await readSummary(current))return 'retry';
  });
  async function checkDeadlines(list:Order[],current:()=>boolean,visibleNow:()=>boolean,failedIds?:Set<string>){
    const force=!!failedIds;
    let processed=0;
    const pending=agendaRefreshQueue(list,new Date(),force).filter(row=>!checked.current.has(row.id));
    setAgendaTotal(pending.length);
    setAgendaProgress(0);
    for(const groups of batch(accountBatches(pending),3)){
      if(!current()||(!force&&loadingQueue.current))return;
      if(!visibleNow())return 'resume';
      await Promise.all(groups.map(async rows=>{
        const next:Record<string,AgendaResult>={};
        try{const {data,error}=await fiscalRead(supabase!.functions.invoke('mercado-livre-invoices',{body:{org:organizationId,
          action:'agenda',...(force?{force:true}:{}),orderIds:rows.map(row=>row.id)}}));
          if(error||!data?.results)throw error??Error('agenda_unavailable');
          if(!current())return;
          const byExternal=new Map(rows.map(row=>[row.external_order_id,row.id]));
          for(const result of data.results as AgendaResult[])for(const external of result.orders){
            const id=byExternal.get(external);if(id)next[id]=result;}
          setAgenda(current=>({...current,...Object.fromEntries(Object.entries(next).filter(([id,result])=>!result.error||isCancelled(result)||!current[id]||current[id].error))}));
        }catch{if(current())setAgenda(current=>({...current,...Object.fromEntries(rows.filter(row=>!current[row.id]).map(row=>[row.id,
          {orders:[row.external_order_id],dispatchAt:null,labelAt:null,shipmentStatus:null,shipmentSubstatus:null,error:'Prazo indisponível.'}]))}));}
        if(!current())return;
        if(failedIds){
          for(const row of rows)if(!next[row.id]||next[row.id].error)failedIds.add(row.id);
          const days=[chosenDay];
          const paid=rows.filter(row=>row.status==='paid'&&pendingDay(next[row.id],days));
          if(paid.length&&visibleNow())await checkInvoices(paid,current,failedIds);
        }
        if(!current())return;
        if(!failedIds||visibleNow())for(const row of rows)checked.current.add(row.id);
        processed+=rows.length;
        setAgendaProgress(processed);
      }));
    }
  }
  const buckets=dispatchWindow(today);
  const {byDay,totals,failedDeadlines}=useMemo(()=>dispatchGroups(orders,agenda,today),[orders,agenda,today]);
  const pendingCount=totals.get(chosenDay)?.size??0;
  const dispatchedCount=dispatched??0;
  const dayCount=dispatchedCount+pendingCount;
  const printing=useDispatchPrint(organizationId,chosenDay,byDay.get(chosenDay)??[],agenda,query,labelFilter,selected,orders,active&&!queueError,()=>setSelected([]));
  const dayOrders=searchSales(byDay.get(chosenDay)??[],agenda,query,labelFilter)
    .sort((left,right)=>{
      // Selecting a checkbox must not move rows to a different page mid-selection.
      if(printing.loaded){
        const a=printing.tablePositions.get(printing.index.get(left.id)?.key??'');
        const b=printing.tablePositions.get(printing.index.get(right.id)?.key??'');
        if(a!==b)return (a??Infinity)-(b??Infinity);
      }
      return printing.loaded?
      (printing.index.get(left.id)?.number??0)-(printing.index.get(right.id)?.number??0):
      (agenda[left.id]?.dispatchAt??'').localeCompare(agenda[right.id]?.dispatchAt??'');
    });
  const summary=useMemo(()=>dispatchSummary(byDay.get(chosenDay)??[],agenda,today),[byDay,chosenDay,agenda,today]);
  const pages=fiscalPages(dayOrders);
  const currentPage=Math.min(page,Math.max(0,pages.length-1));
  const visible=pages[currentPage]??[];
  const eligible=visible.filter(row=>row.channel==='ML'&&row.status==='paid'&&!isCancelled(agenda[row.id])&&
    !['completed','excluded','checking'].includes(agendaBucket(agenda[row.id],today)));
  const selectedRows=eligible.filter(row=>selected.includes(row.id));
  useEffect(()=>{setSelected([]);setPage(0)},[chosenDay,query,labelFilter]);
  const visibleIds=visible.map(row=>row.id).join(',');
  useEffect(()=>{setSelected(current=>current.filter(id=>visible.some(row=>row.id===id)))},[visibleIds]);
  useFiscalPoll(active&&!refreshing&&visible.length>0,visibleIds,60_000,async current=>{
    if(checkingDay.current)return;
    await checkInvoices(visible.filter(row=>row.status==='paid'&&!isCancelled(agenda[row.id])&&
      !retry.current?.ids.has(row.id)),current);
  });
  async function checkInvoices(list:Order[],current:()=>boolean,failedIds?:Set<string>){
    const revision=invoiceRevision.current;
    for(const rows of accountBatches(list)){
      try{const {data,error}=await fiscalRead(supabase!.functions.invoke('mercado-livre-invoices',{body:{org:organizationId,
        action:'status',orderIds:rows.map(row=>row.id)}}));
        if(error||!data?.results)throw error??Error('status_unavailable');
        if(!current()||revision!==invoiceRevision.current)return;const byExternal=new Map(rows.map(row=>[row.external_order_id,row.id]));
        const next:Record<string,InvoiceResult>={};
        for(const result of data.results as InvoiceResult[])for(const external of result.orders){
          const id=byExternal.get(external);if(id)next[id]=result;}
        for(const row of rows)if(!next[row.id]||next[row.id].error)failedIds?.add(row.id);
        setInvoiceResults(current=>({...current,...next}));
      }catch{
        for(const row of rows)failedIds?.add(row.id);
        if(current()&&revision===invoiceRevision.current)setInvoiceResults(current=>({...current,...Object.fromEntries(rows.map(row=>[row.id,
        {orders:[row.external_order_id],error:'Consulta indisponível'}]))}));}
    }
  }
  if(!active)return null;
  async function exportRows(format:'csv'|'xlsx'){await downloadSpreadsheet(format,
    ['pedido','canal','situacao','cliente','moeda','total_minor','criado_em'],orderExportRows(dayOrders),'fila-fiscal');}
  function toggle(id:string){setSelected(current=>{
    const candidate=eligible.find(row=>row.id===id);if(!candidate)return current;
    const pack=eligible.filter(row=>candidate.pack_id&&row.pack_id===candidate.pack_id||row.id===id);
    if(current.includes(id))return current.filter(value=>!pack.some(row=>row.id===value));
    return current.length+pack.length<=50?[...current,...pack.map(row=>row.id)]:current;
  })}
  async function invoiceAction(action:'status'|'emit'){
    if(!supabase||!selectedRows.length)return;
    if(action==='emit'&&!window.confirm(`Solicitar ao Mercado Livre a emissão de NF-e para ${selectedRows.length} pedido(s) selecionado(s)?`))return;
    setInvoiceBusy(true);setInvoiceMessage(action==='emit'?'Solicitando emissão ao Mercado Livre…':'Consultando notas no Mercado Livre…');
    try{
      const {data,error}=await supabase.functions.invoke('mercado-livre-invoices',{body:{org:organizationId,action,
        orderIds:selectedRows.map(row=>row.id)}});
      if(error)throw error;
      if(!data?.results)throw Error('invoice_request_failed');
      const byExternal=new Map(selectedRows.map(row=>[row.external_order_id,row.id]));
      const next:Record<string,InvoiceResult>={};
      for(const result of data.results as InvoiceResult[])for(const external of result.orders){const id=byExternal.get(external);if(id)next[id]=result}
      invoiceRevision.current++;
      setInvoiceResults(current=>({...current,...next}));
      const results=data.results as InvoiceResult[];
      const failures=results.filter(result=>result.error).length;
      setInvoiceMessage(action==='emit'?`${results.length-failures} grupo(s) encaminhado(s) ou com NF-e existente; ${failures} grupo(s) exigem atenção.`:'Consulta concluída.');
    }catch(problem){setInvoiceMessage(await invoiceRequestError(problem))}finally{setInvoiceBusy(false)}
  }
  async function downloadInvoiceFile(row:Order,kind:'xml'|'danfe'){
    if(!supabase)return;
    setInvoiceBusy(true);setInvoiceMessage('Preparando arquivo…');
    try{
      const {data,error}=await supabase.functions.invoke('mercado-livre-invoices',{body:{org:organizationId,action:'document',kind,
        orderIds:[row.id]}});
      if(error||!data)throw Error('download_failed');
      const blob=data instanceof Blob?data:new Blob([data],{type:kind==='danfe'?'application/pdf':'application/xml'});
      const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;
      link.download=`NF-${row.external_order_id}.${kind==='xml'?'xml':'pdf'}`;
      document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
      setInvoiceMessage('Arquivo baixado.');
    }catch{setInvoiceMessage('Arquivo indisponível. Confira o status da nota ou do envio.')}finally{setInvoiceBusy(false)}
  }
  const tabLabel=(value:string)=>value===buckets[0]?'Ontem':value===today?'Hoje':value===addDay(today,1)?'Amanhã':
    new Date(`${value}T12:00:00Z`).toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',timeZone:'UTC'});
  return <div className="operational-page"><PageHeader eyebrow="Operação fiscal" title="Emissão de NF-e"
    description="Organize a emissão e as etiquetas pelo prazo de envio do Mercado Livre."/>
  <Surface title="Fila de emissão e envio" description="Apenas o dia selecionado é atualizado, no horário de Brasília. Prazos a cada cinco minutos e NF-e da página a cada minuto.">
    {refreshText&&<p role="status">{refreshText}</p>}
    {refreshResult&&<p role={partial?'alert':'status'}>{partial?
      'Atualização parcial. Nova tentativa automática em 1 minuto. Confira os dados antes de emitir.':refreshResult}</p>}
    <div className="fiscal-nav">
    <button title="Forçar atualização do dia selecionado" onClick={refreshAll} disabled={refreshing||invoiceBusy||printing.busy}
      aria-busy={refreshing}>Atualizar</button>
    <div className="fiscal-days" role="tablist" aria-label="Prazo de envio">
      {buckets.map(value=><button key={value} role="tab" aria-selected={chosenDay===value} className={chosenDay===value?'active':''}
        disabled={printing.busy||invoiceBusy} onClick={()=>{if(value!==chosenDay){setSelected([]);selectDay(value)}}}>{tabLabel(value)}{chosenDay===value&&<> <span>{pendingCount}</span></>}</button>)}
    </div>
    </div>
    {dispatched!==undefined&&!queueError&&!partial&&!failedDeadlines&&
      <p className="fiscal-breakdown"><strong>{tabLabel(chosenDay)} · {dayCount} {dayCount===1?'envio':'envios'} no total · {dispatchedCount} já {dispatchedCount===1?'despachado':'despachados'} · {pendingCount} {pendingCount===1?'pendente':'pendentes'}</strong>
        {dispatchedCount>0&&<><br/>O número na aba mostra as pendências. Envios já despachados ficam fora da impressão em massa.</>}</p>}
    {summary&&<p className="fiscal-breakdown">{summary}</p>}
    <div className="toolbar fiscal-toolbar"><label>Buscar pedido ou cliente<input placeholder="Pedido, carrinho, envio ou cliente" disabled={printing.busy} value={query} maxLength={120} onChange={e=>setQuery(e.target.value)}/></label>
      <label>Situação da etiqueta<select disabled={printing.busy} value={labelFilter} onChange={e=>setLabelFilter(e.target.value as LabelState|'')}>
        <option value="">Todas</option>{Object.entries(labelStateNames).filter(([value])=>value!=='sent'&&value!=='cancelled').map(([value,name])=><option key={value} value={value}>{name}</option>)}
      </select></label>
      <button disabled={!dayOrders.length} onClick={()=>void exportRows('csv')}>Exportar CSV</button>
      <button disabled={!dayOrders.length} onClick={()=>void exportRows('xlsx')}>Exportar XLSX</button></div>
    {(query||labelFilter)&&<p role="status">{new Set(dayOrders.map(row=>saleKey(row,agenda[row.id]))).size} envio(s) · {dayOrders.length} pedido(s)</p>}
    {agendaProgress<agendaTotal&&<p role="status">Conferindo prazos do dia e classificando novas vendas · {agendaProgress} de {agendaTotal}. Os dados já salvos permanecem disponíveis.</p>}
    {failedDeadlines>0&&<p role="alert">Não foi possível consultar o prazo de {failedDeadlines} venda(s). Pedidos sem prazo confirmado não entram na fila.</p>}
    {coverage&&coverage.missing_paid>0&&<CoverageNotice {...coverage}/>}
    <div className="toolbar fiscal-actions"><button disabled={!eligible.length||invoiceBusy||refreshing||printing.busy} onClick={()=>setSelected(eligible.slice(0,50).map(row=>row.id))}>
      Selecionar pedidos desta página</button><button disabled={!selected.length||invoiceBusy||printing.busy} onClick={()=>setSelected([])}>Limpar seleção</button>
      <span>{selectedRows.length} de {visible.length} selecionados</span>
      <button disabled={!selectedRows.length||refreshing||invoiceBusy||printing.busy} onClick={()=>void invoiceAction('emit')}>Emitir NF-e selecionadas</button>
      <button title="Salvar arquivo .zpl sem imprimir. O Mercado Livre pode marcar as etiquetas como impressas."
        disabled={printing.disabled||invoiceBusy||refreshing||queueError} onClick={()=>void printing.downloadZpl()}>Baixar Etiquetas</button>
      {printing.lot?.remaining?.length?<button disabled={printing.disabled||invoiceBusy||refreshing||queueError}
        onClick={()=>void printing.print('both')}>Retomar impressão pendente</button>:<>
        <button title="Zebra ZD220 · ZPL II" disabled={printing.disabled||invoiceBusy||refreshing||queueError}
          onClick={()=>void printing.print('label')}>Imprimir etiquetas</button>
        <button title="Brother DCP-T530DW" disabled={printing.disabled||invoiceBusy||refreshing||queueError}
          onClick={()=>void printing.print('sheet')}>Imprimir folhas</button>
        <button title="Etiquetas na Zebra e folhas A4 na Brother, na mesma ordem"
          disabled={printing.disabled||invoiceBusy||refreshing||queueError}
          onClick={()=>void printing.print('both')}>Imprimir Tudo</button>
      </>}</div>
    {printing.hint&&<div className="toolbar fiscal-print">
      <strong>{printing.hint}</strong>
      {!printing.lot&&printing.lastLot?.id&&<>
        <span>Último lote · {printing.lastLot.keys.length} envio(s)</span>
        {printing.lastLot.label===0&&<button disabled={printing.busy||!printing.loaded||invoiceBusy||refreshing||queueError}
          onClick={()=>printing.reopen('label')}>Imprimir etiquetas do último lote</button>}
        {printing.lastLot.sheet===0&&<button disabled={printing.busy||!printing.loaded||invoiceBusy||refreshing||queueError}
          onClick={()=>printing.reopen('sheet')}>Imprimir folhas do último lote</button>}
        <button className="secondary" disabled={printing.busy||invoiceBusy||refreshing||queueError}
          onClick={()=>printing.reopen()}>Reabrir último lote</button>
      </>}
      {printing.lot&&<>
        <button disabled={printing.busy} onClick={printing.clear}>Encerrar lote</button>
        {printing.lot.uncertain&&!printing.busy?<div role="alert">
          Confira a fila do Windows. Resultado incerto na {printing.lot.uncertain==='label'?'Zebra':'Brother'}
          {printing.lot.pending&&(printing.lot.pending.single?' · posição '+printing.lot.pending.single:
            ' · bloco '+(printing.lot.pending.from+1)+' a '+printing.lot.pending.end)}.
          {printing.lot.pending&&<button disabled={printing.busy} onClick={()=>printing.resolveJob(true)}>Bloco inteiro na fila</button>}
          <button disabled={printing.busy} onClick={()=>printing.resolveJob(false)}>Bloco ausente da fila</button>
        </div>:<details>
          <summary>Reimpressão individual e histórico</summary>
          <div className="toolbar">
            <label>Posição no lote<input type="number" min="1" max={printing.lot.keys.length}
              value={printing.individual} onChange={event=>printing.setIndividual(event.target.value)}/></label>
            {(['label','sheet'] as const).map(kind=><button key={kind} type="button"
              disabled={printing.disabled||!!printing.lot?.remaining?.length||invoiceBusy||refreshing||!Number.isInteger(Number(printing.individual))||
                Number(printing.individual)<1||Number(printing.individual)>printing.lot!.keys.length}
              onClick={()=>void printing.print(kind,Number(printing.individual))}>
              {kind==='label'?'Reimprimir etiqueta':'Reimprimir folha'}</button>)}
          </div>
          {printing.lot.jobs?.map((job,i)=><div key={i}>{new Date(job.at).toLocaleString('pt-BR')} · {job.kind==='label'?'Zebra':'Brother'} · {
            job.single?'posição '+job.single:(job.kind==='sheet'?'páginas ':'etiquetas ')+(job.from+1)+' a '+job.end} · {
            job.manual?'conferência manual':'enviado à fila'}</div>)}
        </details>}
      </>}
      <small>O Mercado Livre pode marcar as etiquetas do lote como impressas ao fornecer o ZPL II para impressão na Zebra ou download.</small>
    </div>}
    {active&&printing.preview&&<DispatchPreview preview={printing.preview}
      onCancel={printing.cancelPreview} onConfirm={includeDanfe=>void printing.confirmPrint(includeDanfe)}/>}
    {printing.message&&<p role="status">{printing.message}</p>}
    {invoiceMessage&&<p role="status">{invoiceMessage}</p>}
    {queueError&&<p role="alert">{orders.length?'Falha ao atualizar a fila fiscal. Exibindo os últimos pedidos carregados.':'Não foi possível carregar a fila fiscal.'}</p>}
    {message!==''?<p role="status">{message??'Carregando vendas pagas…'}</p>:queueError&&!orders.length?null:!dayOrders.length?<p role="status">{agendaProgress<agendaTotal
      ?'Classificando os prazos de envio. Os pedidos aparecerão aqui conforme a consulta avança.':
        labelFilter?'Nenhum pedido com essa situação de etiqueta neste dia.':'Nenhuma venda nesta página.'}</p>:
      <div className="table-scroll"><table><thead><tr><th>Selecionar</th><th>Expedição</th><th>Pedido</th><th>Cliente</th><th>Enviar até (Brasília)</th><th>Etiqueta</th><th>Total</th><th>NF-e</th><th>Detalhes</th></tr></thead>
      <tbody>{visible.map(row=><tr key={row.id}><td><input type="checkbox" aria-label={`Selecionar pedido ${row.external_order_id}`}
        checked={selected.includes(row.id)} disabled={!eligible.includes(row)||refreshing||invoiceBusy||printing.busy}
        onChange={()=>toggle(row.id)}/></td>
        <td>{printing.loaded&&printing.index.has(row.id)?<div className="dispatch-item">
          <strong>{printing.positions.has(printing.index.get(row.id)!.key)&&
            'Lote #'+String(printing.positions.get(printing.index.get(row.id)!.key)).padStart(3,'0')+' · '}{printing.index.get(row.id)!.title}</strong>
          {printing.positions.has(printing.index.get(row.id)!.key)&&!printing.index.get(row.id)!.mixed&&
            <span>{printing.groups.get(printing.index.get(row.id)!.product)?.shipments} envio(s) simples no lote · {printing.groups.get(printing.index.get(row.id)!.product)?.units} un.</span>}
          <span>{printing.index.get(row.id)!.count>0?printing.index.get(row.id)!.count+' un. vendidas no dia · ':''}
            {printing.index.get(row.id)!.units||'—'} un. no envio</span>
          </div>:'—'}</td><td>{row.external_order_id}{row.pack_id&&<div>Carrinho {row.pack_id}</div>}
        {(agenda[row.id]?.shipmentId||row.shipment_id)&&<div>Envio {agenda[row.id]?.shipmentId??row.shipment_id}</div>}</td><td>{row.customer_name??'—'}</td>
      <td>{agenda[row.id]?.dispatchAt?new Date(agenda[row.id].dispatchAt!).toLocaleString('pt-BR',{timeZone:zone}):
        agenda[row.id]?.error?'Prazo indisponível':'A confirmar'}</td>
      <td>{labelStateNames[labelState(agenda[row.id])]}</td>
      <td>{row.currency&&row.total_minor!=null?`${row.currency} ${(row.total_minor/100).toFixed(2)}`:'—'}</td>
      <td>{row.status==='cancelled'||isCancelled(agenda[row.id])?'Venda cancelada':invoiceSummary(invoiceResults[row.id])}
        {!isCancelled(agenda[row.id])&&invoiceResults[row.id]?.invoice?.status==='authorized'&&<span> <button disabled={invoiceBusy}
          onClick={()=>void downloadInvoiceFile(row,'xml')}>XML</button> <button disabled={invoiceBusy}
          onClick={()=>void downloadInvoiceFile(row,'danfe')}>DANFE</button></span>}</td>
      <td>{row.source==='snapshot'?(row.status==='cancelled'||isCancelled(agenda[row.id])?'Mercado Livre':'Integração pendente no ERP'):<OrderDetails orderId={row.id} externalId={row.external_order_id} organizationId={organizationId}/>}</td></tr>)}</tbody></table></div>}
    {pages.length>1&&<div className="toolbar fiscal-pagination"><button disabled={currentPage===0} onClick={()=>{setPage(currentPage-1);setSelected([])}}>Anterior</button>
      <span>Página {currentPage+1} de {pages.length}</span><button disabled={currentPage+1>=pages.length}
        onClick={()=>{setPage(currentPage+1);setSelected([])}}>Próxima</button></div>}
    <p className="fiscal-hint">Zebra ZD220 em ZPL II para etiquetas e Brother DCP-T530DW em PDF para folhas A4. Sem seleção, o lote inclui os envios liberados em todas as páginas do dia, respeitando o filtro de etiqueta. Encerre o lote para mudar a seleção.</p>
  </Surface></div>;
}
