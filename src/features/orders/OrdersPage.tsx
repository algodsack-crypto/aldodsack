import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { downloadSpreadsheet } from '../../lib/spreadsheet';
import OrganizationScope from '../organizations/OrganizationScope';
import OrderDetails from './OrderDetails';
import PageHeader from '../../components/PageHeader';
import Surface from '../../components/Surface';

export type Order={id:string;external_order_id:string;marketplace_account_id?:string;pack_id?:string|null;channel:string;status:string;created_at?:string;customer_name?:string|null;currency?:string;total_minor?:number;source?:string;
  dispatch_at?:string|null;label_available_at?:string|null;shipment_status?:string|null;shipment_substatus?:string|null;
  logistic_type?:string|null;agenda_checked_at?:string|null;sla_checked_at?:string|null;remote_order_status?:string|null};
export type OrderFilters={dateFrom:string;dateTo:string;customer:string;sku:string;channel:string;status:string;limit:number};
type InvoiceResult={orders:string[];invoice?:{status:string;id:string;number:number|null;series:string|null;key:string|null;error:string|null}|null;
  error?:string;source?:string};
type AgendaResult={orders:string[];dispatchAt:string|null;labelAt:string|null;shipmentStatus:string|null;
  shipmentSubstatus:string|null;logisticType?:string|null;orderStatus?:string|null;error?:string};
const dispatched=(status:string|null,substatus:string|null)=>
  ['shipped','delivered','returned','not_delivered'].includes(status??'')||
  ['in_hub','picked_up','dropped_off'].includes(substatus??'');
type FiscalCoverage={missing_paid:number;insufficient_stock:number;unmapped_line:number};
const labelStateNames={ready:'Pronta para imprimir',buffered:'Aguardando liberação',invoice_pending:'Aguardando NF-e',
  printed:'Impressa',packing:'Em separação',sent:'Enviada',other:'Outro estado',unknown:'A verificar'} as const;
type LabelState=keyof typeof labelStateNames;
export function labelState(result?:AgendaResult):LabelState{
  if(!result||result.error)return 'unknown';
  if(dispatched(result.shipmentStatus,result.shipmentSubstatus))return 'sent';
  if(!result.shipmentStatus)return 'unknown';
  if(result.shipmentSubstatus==='ready_to_print')return 'ready';
  if(result.shipmentSubstatus==='buffered')return 'buffered';
  if(result.shipmentSubstatus==='invoice_pending')return 'invoice_pending';
  if(result.shipmentSubstatus==='printed')return 'printed';
  if(result.shipmentSubstatus==='in_packing_list')return 'packing';
  return 'other';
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

const zone='America/Sao_Paulo';
export function localDay(value:Date|string){const parts=new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'})
  .formatToParts(value instanceof Date?value:new Date(value));
  const part=(kind:string)=>parts.find(item=>item.type===kind)?.value??'';
  return `${part('year')}-${part('month')}-${part('day')}`;}
function addDay(day:string,offset:number){const [year,month,date]=day.split('-').map(Number);
  return new Date(Date.UTC(year,month-1,date+offset)).toISOString().slice(0,10);}
export function cachedAgenda(row:Order):AgendaResult|undefined{
  if(!row.agenda_checked_at)return undefined;
  return {orders:[row.external_order_id],dispatchAt:row.dispatch_at??null,labelAt:row.label_available_at??null,
    shipmentStatus:row.shipment_status??null,shipmentSubstatus:row.shipment_substatus??null,
    logisticType:row.logistic_type??null,orderStatus:row.remote_order_status??null};
}
export function agendaRefreshQueue(rows:Order[],now:Date){
  const today=localDay(now),lastDay=addDay(today,6),time=now.getTime();
  const priority=(row:Order)=>{
    if(row.remote_order_status==='cancelled'||row.shipment_status==='cancelled'||
      dispatched(row.shipment_status??null,row.shipment_substatus??null))return 3;
    if(!row.dispatch_at)return 1;
    return localDay(row.dispatch_at)<=lastDay?0:2;
  };
  return rows.filter(row=>{
    if(row.logistic_type==='fulfillment'||row.shipment_substatus==='in_warehouse')return false;
    // shortcut: posted orders no longer affect pending counts; rescan them when historical tracking is added.
    if(priority(row)===3)return false;
    const checked=row.agenda_checked_at?Date.parse(row.agenda_checked_at):NaN;
    return !Number.isFinite(checked)||!row.logistic_type||time-checked>=5*60_000;
  }).sort((left,right)=>priority(left)-priority(right)||
    (priority(left)===0||priority(left)===2?(left.dispatch_at??'').localeCompare(right.dispatch_at??''):
      (right.created_at??'').localeCompare(left.created_at??'')));
}
export function agendaBucket(agenda:AgendaResult|undefined,today:string){
  if(!agenda)return 'checking';
  if(agenda.error)return 'unknown';
  if(agenda.logisticType==='fulfillment'||agenda.shipmentSubstatus==='in_warehouse')return 'excluded';
  if(agenda.orderStatus==='cancelled'||agenda.shipmentStatus==='cancelled')return 'excluded';
  if(dispatched(agenda.shipmentStatus,agenda.shipmentSubstatus))return 'completed';
  if(!agenda.dispatchAt)return 'unknown';
  const day=localDay(agenda.dispatchAt);
  return day<today?'overdue':day>addDay(today,6)?'later':day;}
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

export default function OrdersPage(){return <div className="operational-page"><PageHeader eyebrow="Operação fiscal" title="Emissão de NF-e"
  description="Organize a emissão e as etiquetas pelo prazo de envio do Mercado Livre."/>
  <OrganizationScope>{organizationId=><OrderList key={organizationId} organizationId={organizationId}/>}</OrganizationScope></div>}
function OrderList({organizationId}:{organizationId:string}){
  const [orders,setOrders]=useState<Order[]>([]); const [message,setMessage]=useState('Carregando vendas pagas…');
  const [coverage,setCoverage]=useState<FiscalCoverage|null>(null);
  const [selected,setSelected]=useState<string[]>([]),[invoiceResults,setInvoiceResults]=useState<Record<string,InvoiceResult>>({});
  const [agenda,setAgenda]=useState<Record<string,AgendaResult>>({}),[agendaProgress,setAgendaProgress]=useState(0);
  const [agendaTotal,setAgendaTotal]=useState(0);
  const [invoiceMessage,setInvoiceMessage]=useState(''),[invoiceBusy,setInvoiceBusy]=useState(false);
  const [query,setQuery]=useState(''),[labelFilter,setLabelFilter]=useState<LabelState|''>('');
  const [day,setDay]=useState(localDay(new Date())),[page,setPage]=useState(0);
  const [today,setToday]=useState(localDay(new Date()));
  const requested=useRef(new Map<string,number>());
  useEffect(()=>{const timer=setInterval(()=>setToday(localDay(new Date())),60_000);return()=>clearInterval(timer)},[]);
  useEffect(()=>{let active=true; async function load(){if(!supabase)return;
    try{const rows:Order[]=[];for(let offset=0;;offset+=500){
      const {data,error}=await supabase.rpc('fiscal_queue',{org_id:organizationId,result_offset:offset,result_limit:500});
      if(error)throw error;if(!active)return;
      rows.push(...(data??[]) as Order[]);if((data??[]).length<500)break;
    }const cached:Record<string,AgendaResult>={};
      for(const row of rows){const result=cachedAgenda(row);if(result)cached[row.id]=result;}
      setAgenda(current=>({...current,...cached}));
      setOrders(current=>current.length===rows.length&&current.every((row,index)=>row.id===rows[index].id&&
        row.pack_id===current[index].pack_id&&row.status===current[index].status&&
        row.agenda_checked_at===current[index].agenda_checked_at&&
        row.remote_order_status===current[index].remote_order_status)?current:rows);
      const result=await supabase.rpc('fiscal_queue_coverage',{org_id:organizationId});
      if(active)setCoverage(result.error?null:{missing_paid:Number(result.data?.[0]?.missing_paid??0),
        insufficient_stock:Number(result.data?.[0]?.insufficient_stock??0),
        unmapped_line:Number(result.data?.[0]?.unmapped_line??0)});
      setMessage(rows.length?'':'Nenhuma venda paga do Mercado Livre.');
    }catch{if(active)setMessage('Não foi possível carregar a fila fiscal.')}}
    void load();const timer=setInterval(()=>{if(active)void load()},5*60_000);
    return()=>{active=false;clearInterval(timer)}},[organizationId]);
  useEffect(()=>{if(!orders.length||!supabase)return;let active=true,running=false;
    async function refresh(){if(running)return;running=true;let processed=0;const now=new Date();
      const pending=agendaRefreshQueue(orders,now).filter(row=>now.getTime()-(requested.current.get(row.id)??0)>=5*60_000);
      setAgendaTotal(pending.length);setAgendaProgress(0);
      try{
      for(const groups of batch(accountBatches(pending),3)){
      if(!active)return;
      await Promise.all(groups.map(async rows=>{
        for(const row of rows)requested.current.set(row.id,Date.now());
        try{const {data,error}=await supabase!.functions.invoke('mercado-livre-invoices',{body:{org:organizationId,
          action:'agenda',orderIds:rows.map(row=>row.id)}});
          if(error||!data?.results)throw error??Error('agenda_unavailable');
          if(!active)return;
          const byExternal=new Map(rows.map(row=>[row.external_order_id,row.id]));
          const next:Record<string,AgendaResult>={};
          for(const result of data.results as AgendaResult[])for(const external of result.orders){
            const id=byExternal.get(external);if(id)next[id]=result;}
          setAgenda(current=>({...current,...Object.fromEntries(Object.entries(next).filter(([id,result])=>!result.error||!current[id]||current[id].error))}));
        }catch{if(active)setAgenda(current=>({...current,...Object.fromEntries(rows.filter(row=>!current[row.id]).map(row=>[row.id,
          {orders:[row.external_order_id],dispatchAt:null,labelAt:null,shipmentStatus:null,shipmentSubstatus:null,error:'Prazo indisponível.'}]))}));}
        for(const row of rows)requested.current.set(row.id,Date.now());
        processed+=rows.length;if(active)setAgendaProgress(processed);
      }));
    }}finally{running=false}}void refresh();const timer=setInterval(()=>{if(active)void refresh()},5*60_000);
    return()=>{active=false;clearInterval(timer)}},[organizationId,orders]);
  const days=Array.from({length:7},(_,index)=>addDay(today,index));
  const failedDeadlines=orders.filter(row=>agenda[row.id]?.error).length;
  const buckets=[...days,'overdue','unknown','later','completed'];
  const chosenDay=buckets.includes(day)?day:today;
  const matches=(row:Order)=>!query.trim()||`${row.external_order_id} ${row.customer_name??''}`.toLocaleLowerCase('pt-BR')
    .includes(query.trim().toLocaleLowerCase('pt-BR'));
  const dayOrders=orders.filter(row=>agendaBucket(agenda[row.id],today)===chosenDay&&matches(row)
    &&(!labelFilter||labelState(agenda[row.id])===labelFilter))
    .sort((left,right)=>(agenda[left.id]?.dispatchAt??'').localeCompare(agenda[right.id]?.dispatchAt??''));
  const pages=fiscalPages(dayOrders);
  const currentPage=Math.min(page,Math.max(0,pages.length-1));
  const visible=pages[currentPage]??[];
  const selectedRows=visible.filter(row=>selected.includes(row.id));
  useEffect(()=>{setSelected([]);setPage(0)},[chosenDay,query,labelFilter]);
  useEffect(()=>{setSelected(current=>current.filter(id=>visible.some(row=>row.id===id)))},[visible.map(row=>row.id).join(',')]);
  useEffect(()=>{if(!visible.length||!supabase)return;let active=true;
    async function refresh(){for(const rows of accountBatches(visible)){
      try{const {data,error}=await supabase!.functions.invoke('mercado-livre-invoices',{body:{org:organizationId,
        action:'status',orderIds:rows.map(row=>row.id)}});
        if(error||!data?.results)throw error??Error('status_unavailable');
        if(!active)return;const byExternal=new Map(rows.map(row=>[row.external_order_id,row.id]));
        const next:Record<string,InvoiceResult>={};
        for(const result of data.results as InvoiceResult[])for(const external of result.orders){
          const id=byExternal.get(external);if(id)next[id]=result;}
        setInvoiceResults(current=>({...current,...next}));
      }catch{if(active)setInvoiceResults(current=>({...current,...Object.fromEntries(rows.map(row=>[row.id,
        {orders:[row.external_order_id],error:'Consulta indisponível'}]))}));}
    }}void refresh();const timer=setInterval(()=>{if(active)void refresh()},60_000);
    return()=>{active=false;clearInterval(timer)}},[organizationId,visible.map(row=>row.id).join(',')]);
  async function exportRows(format:'csv'|'xlsx'){await downloadSpreadsheet(format,
    ['pedido','canal','situacao','cliente','moeda','total_minor','criado_em'],orderExportRows(dayOrders),'fila-fiscal');}
  function toggle(id:string){setSelected(current=>{
    const candidate=visible.find(row=>row.id===id);if(!candidate)return current;
    const pack=visible.filter(row=>candidate.pack_id&&row.pack_id===candidate.pack_id||row.id===id);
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
      setInvoiceResults(current=>({...current,...next}));
      const results=data.results as InvoiceResult[];
      const failures=results.filter(result=>result.error).length;
      setInvoiceMessage(action==='emit'?`${results.length-failures} grupo(s) encaminhado(s) ou com NF-e existente; ${failures} grupo(s) exigem atenção.`:'Consulta concluída.');
    }catch(problem){setInvoiceMessage(await invoiceRequestError(problem))}finally{setInvoiceBusy(false)}
  }
  async function downloadInvoiceFile(action:'document'|'label',rows:Order[],kind?:'xml'|'danfe'){
    if(!supabase||!rows.length)return;
    setInvoiceBusy(true);setInvoiceMessage('Preparando arquivo…');
    try{
      const {data,error}=await supabase.functions.invoke('mercado-livre-invoices',{body:{org:organizationId,action,kind,
        orderIds:rows.map(row=>row.id)}});
      if(error||!data)throw Error('download_failed');
      const blob=data instanceof Blob?data:new Blob([data],{type:action==='label'||kind==='danfe'?'application/pdf':'application/xml'});
      const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;
      link.download=action==='label'?'Etiquetas-Mercado-Livre.pdf':`NF-${rows[0].external_order_id}.${kind==='xml'?'xml':'pdf'}`;
      document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
      setInvoiceMessage('Arquivo baixado.');
    }catch{setInvoiceMessage('Arquivo indisponível. Confira o status da nota ou do envio.')}finally{setInvoiceBusy(false)}
  }
  const tabLabel=(value:string)=>value==='overdue'?'Atrasados':value==='unknown'?'Sem prazo':value==='later'?'Após 7 dias':
    value==='completed'?'Enviados':value===today?'Hoje':value===addDay(today,1)?'Amanhã':
    new Date(`${value}T12:00:00Z`).toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',timeZone:'UTC'});
  return <Surface title="Fila de emissão e envio" description="Prazo de despacho do Mercado Livre, no horário de Brasília. Envios conferidos a cada cinco minutos enquanto esta página estiver aberta; NF-e atualizada a cada minuto. Os totais representam pedidos, não pacotes.">
    <div className="fiscal-days" role="tablist" aria-label="Prazo de envio">
      {buckets.map(value=><button key={value} role="tab" aria-selected={chosenDay===value} className={chosenDay===value?'active':''}
        onClick={()=>setDay(value)}>{tabLabel(value)} <span>{orders.filter(row=>agendaBucket(agenda[row.id],today)===value).length}</span></button>)}
    </div>
    <div className="toolbar fiscal-toolbar"><label>Buscar pedido ou cliente<input value={query} maxLength={120} onChange={e=>setQuery(e.target.value)}/></label>
      <label>Situação da etiqueta<select value={labelFilter} onChange={e=>setLabelFilter(e.target.value as LabelState|'')}>
        <option value="">Todas</option>{Object.entries(labelStateNames).map(([value,name])=><option key={value} value={value}>{name}</option>)}
      </select></label>
      <button disabled={!dayOrders.length} onClick={()=>void exportRows('csv')}>Exportar CSV</button>
      <button disabled={!dayOrders.length} onClick={()=>void exportRows('xlsx')}>Exportar XLSX</button></div>
    {agendaProgress<agendaTotal&&<p role="status">Atualizando prazos em segundo plano: {agendaProgress} de {agendaTotal} vendas. Os dados já salvos permanecem disponíveis.</p>}
    {failedDeadlines>0&&<p role="alert">Não foi possível consultar o prazo de {failedDeadlines} venda(s). Elas aparecem em “Sem prazo” e serão consultadas novamente automaticamente.</p>}
    {coverage&&coverage.missing_paid>0&&<p role="status">{coverage.missing_paid} venda(s) paga(s) sem pedido integrado no ERP, excluindo envios Full:
      {' '}{coverage.insufficient_stock} por estoque insuficiente, {coverage.unmapped_line} por produto sem vínculo
      {coverage.missing_paid-coverage.insufficient_stock-coverage.unmapped_line>0&&
        ` e ${coverage.missing_paid-coverage.insufficient_stock-coverage.unmapped_line} aguardando diagnóstico`}.
      Esta é uma pendência de integração no ERP, separada da quantidade ainda a despachar em cada dia.</p>}
    <div className="toolbar fiscal-actions"><button disabled={!visible.length||invoiceBusy} onClick={()=>setSelected(visible.map(row=>row.id))}>
      Selecionar pedidos desta página</button><button disabled={!selected.length||invoiceBusy} onClick={()=>setSelected([])}>Limpar seleção</button>
      <span>{selectedRows.length} de {visible.length} selecionados</span>
      <button disabled={!selectedRows.length||invoiceBusy} onClick={()=>void invoiceAction('emit')}>Emitir NF-e selecionadas</button>
      <button disabled={!selectedRows.length||invoiceBusy||selectedRows.some(row=>!['ready_to_print','printed'].includes(agenda[row.id]?.shipmentSubstatus??''))}
        onClick={()=>void downloadInvoiceFile('label',selectedRows)}>Baixar etiquetas</button></div>
    {invoiceMessage&&<p role="status">{invoiceMessage}</p>}
    {message?<p role="status">{message}</p>:!dayOrders.length?<p role="status">{agendaProgress<agendaTotal
      ?'Classificando os prazos de envio. Os pedidos aparecerão aqui conforme a consulta avança.':
        labelFilter?'Nenhum pedido com essa situação de etiqueta neste dia.':'Nenhuma venda nesta página.'}</p>:
      <div className="table-scroll"><table><thead><tr><th>Selecionar</th><th>Pedido</th><th>Cliente</th><th>Enviar até (Brasília)</th><th>Etiqueta</th><th>Total</th><th>NF-e</th><th>Detalhes</th></tr></thead>
      <tbody>{visible.map(row=><tr key={row.id}><td><input type="checkbox" aria-label={`Selecionar pedido ${row.external_order_id}`}
        checked={selected.includes(row.id)} disabled={row.channel!=='ML'||row.status!=='paid'||invoiceBusy}
        onChange={()=>toggle(row.id)}/></td><td>{row.external_order_id}{row.pack_id&&<div>Carrinho {row.pack_id}</div>}</td><td>{row.customer_name??'—'}</td>
      <td>{agenda[row.id]?.dispatchAt?new Date(agenda[row.id].dispatchAt!).toLocaleString('pt-BR',{timeZone:zone}):
        agenda[row.id]?.error?'Prazo indisponível':'A confirmar'}</td>
      <td>{labelStateNames[labelState(agenda[row.id])]}</td>
      <td>{row.currency&&row.total_minor!=null?`${row.currency} ${(row.total_minor/100).toFixed(2)}`:'—'}</td>
      <td>{invoiceSummary(invoiceResults[row.id])}
        {invoiceResults[row.id]?.invoice?.status==='authorized'&&<span> <button disabled={invoiceBusy}
          onClick={()=>void downloadInvoiceFile('document',[row],'xml')}>XML</button> <button disabled={invoiceBusy}
          onClick={()=>void downloadInvoiceFile('document',[row],'danfe')}>DANFE</button></span>}</td>
      <td>{row.source==='snapshot'?'Pendente de integração':<OrderDetails orderId={row.id} externalId={row.external_order_id} organizationId={organizationId}/>}</td></tr>)}</tbody></table></div>}
    {pages.length>1&&<div className="toolbar fiscal-pagination"><button disabled={currentPage===0} onClick={()=>{setPage(currentPage-1);setSelected([])}}>Anterior</button>
      <span>Página {currentPage+1} de {pages.length}</span><button disabled={currentPage+1>=pages.length}
        onClick={()=>{setPage(currentPage+1);setSelected([])}}>Próxima</button></div>}
    <p className="fiscal-hint">As etiquetas são liberadas pelo Mercado Livre conforme o envio. A impressão de pedidos terá espaço nesta rotina futuramente.</p>
  </Surface>;
}
