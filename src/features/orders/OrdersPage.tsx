import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { downloadSpreadsheet } from '../../lib/spreadsheet';
import { fetchAllPages } from '../../lib/fetchAllPages';
import OrganizationScope from '../organizations/OrganizationScope';
import OrderDetails from './OrderDetails';
import PageHeader from '../../components/PageHeader';
import Surface from '../../components/Surface';

const labels:Record<string,string>={pending:'Pendente',confirmed:'Confirmado',paid:'Pago',shipped:'Enviado',delivered:'Entregue',
  cancelled:'Cancelado',review_required:'Revisão necessária',cancellation_review:'Cancelamento em análise',
  cancelled_before_dispatch:'Cancelado antes do envio'};
export type Order={id:string;external_order_id:string;channel:string;status:string;created_at?:string;customer_name?:string|null;currency?:string;total_minor?:number};
export type OrderFilters={dateFrom:string;dateTo:string;customer:string;sku:string;channel:string;status:string;limit:number};
type InvoiceResult={orders:string[];invoice?:{status:string;id:string;number:number|null;series:string|null;key:string|null;error:string|null}|null;
  error?:string;source?:string};
const invoiceLabels:Record<string,string>={authorized:'Autorizada',pending:'Em processamento',rejected:'Rejeitada',cancelled:'Cancelada'};
function invoiceSummary(result?:InvoiceResult){
  if(result?.error)return result.error;
  const invoice=result?.invoice;
  if(!invoice)return 'Não consultada';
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

export default function OrdersPage(){return <div className="operational-page"><PageHeader eyebrow="Operação" title="Pedidos"
  description="Acompanhe vendas, expedições e ocorrências de todos os canais."/>
  <OrganizationScope>{organizationId=><OrderList key={organizationId} organizationId={organizationId}/>}</OrganizationScope></div>}
function OrderList({organizationId}:{organizationId:string}){
  const [orders,setOrders]=useState<Order[]>([]); const [message,setMessage]=useState('Carregando pedidos…');
  const [selected,setSelected]=useState<string[]>([]),[invoiceResults,setInvoiceResults]=useState<Record<string,InvoiceResult>>({});
  const [invoiceMessage,setInvoiceMessage]=useState(''),[invoiceBusy,setInvoiceBusy]=useState(false);
  const [filters,setFilters]=useState<OrderFilters>({dateFrom:'',dateTo:'',customer:'',sku:'',channel:'',status:'',limit:200});
  useEffect(()=>{let active=true; async function load(){const client=supabase;if(!client)return; setMessage('Carregando pedidos…');
    const args=Object.fromEntries(Object.entries(buildOrderSearchArgs(organizationId,filters)).filter(([,value])=>value!==null));
    const {data,error}=await client.rpc('search_orders',args);
    const rows=data===undefined&&!error?await fetchAllPages<Order>((from,to)=>client.from('orders')
      .select('id,external_order_id,channel,status,created_at,currency,total_minor').eq('organization_id',organizationId)
      .order('created_at',{ascending:false}).order('id').range(from,to)):data;
    if(!active)return; if(error)setMessage('Não foi possível carregar os pedidos.'); else {setOrders((rows??[]) as Order[]);setMessage(rows?.length?'':'Nenhum pedido encontrado.');}}
    void load(); return()=>{active=false}},[organizationId,filters]);
  const set=<K extends keyof OrderFilters>(key:K,value:OrderFilters[K])=>setFilters(current=>({...current,[key]:value}));
  async function exportRows(format:'csv'|'xlsx'){await downloadSpreadsheet(format,
    ['pedido','canal','situacao','cliente','moeda','total_minor','criado_em'],orderExportRows(orders),'pedidos');}
  const eligible=orders.filter(row=>row.channel==='ML'&&row.status==='paid');
  const selectedRows=orders.filter(row=>selected.includes(row.id));
  function toggle(id:string){setSelected(current=>current.includes(id)?current.filter(value=>value!==id):current.length<50?[...current,id]:current)}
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
      const failures=(data.results as InvoiceResult[]).filter(result=>result.error).length;
      setInvoiceMessage(action==='emit'?`Emissão solicitada. ${failures} grupo(s) exigem atenção.`:'Consulta concluída.');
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
  return <Surface title="Lista de pedidos" description="Use os filtros para localizar pedidos e exportar os resultados.">
    <div className="filters toolbar"><label>Data inicial<input type="date" value={filters.dateFrom} onChange={e=>set('dateFrom',e.target.value)}/></label>
    <label>Data final<input type="date" value={filters.dateTo} onChange={e=>set('dateTo',e.target.value)}/></label>
    <label>Cliente<input value={filters.customer} maxLength={120} onChange={e=>set('customer',e.target.value)}/></label>
    <label>SKU<input value={filters.sku} maxLength={120} onChange={e=>set('sku',e.target.value)}/></label>
    <label>Canal<select value={filters.channel} onChange={e=>set('channel',e.target.value)}><option value="">Todos</option><option value="ML">Mercado Livre</option><option value="Shopee">Shopee</option></select></label>
    <label>Situação<select value={filters.status} onChange={e=>set('status',e.target.value)}><option value="">Todas</option>
      {Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
    <button disabled={!orders.length} onClick={()=>void exportRows('csv')}>Exportar CSV</button>
    <button disabled={!orders.length} onClick={()=>void exportRows('xlsx')}>Exportar XLSX</button></div>
    <div className="toolbar"><button disabled={!eligible.length||invoiceBusy} onClick={()=>setSelected(eligible.slice(0,50).map(row=>row.id))}>
      Selecionar até 50 pedidos pagos ML</button><button disabled={!selected.length||invoiceBusy} onClick={()=>setSelected([])}>Limpar seleção</button>
      <span>{selected.length} de 50 selecionados</span>
      <button disabled={!selectedRows.length||invoiceBusy} onClick={()=>void invoiceAction('status')}>Consultar NF-e</button>
      <button disabled={!selectedRows.length||invoiceBusy} onClick={()=>void invoiceAction('emit')}>Emitir NF-e selecionadas</button>
      <button disabled={!selectedRows.length||invoiceBusy} onClick={()=>void downloadInvoiceFile('label',selectedRows)}>Baixar etiquetas</button></div>
    {invoiceMessage&&<p role="status">{invoiceMessage}</p>}
    {message?<p role="status">{message}</p>:<div className="table-scroll"><table><thead><tr><th>Selecionar</th><th>Pedido</th><th>Cliente</th><th>Canal</th><th>Situação</th><th>Total</th><th>NF-e</th><th>Detalhes</th></tr></thead>
      <tbody>{orders.map(row=><tr key={row.id}><td><input type="checkbox" aria-label={`Selecionar pedido ${row.external_order_id}`}
        checked={selected.includes(row.id)} disabled={row.channel!=='ML'||row.status!=='paid'||invoiceBusy}
        onChange={()=>toggle(row.id)}/></td><td>{row.external_order_id}</td><td>{row.customer_name??'—'}</td><td>{row.channel==='ML'?'Mercado Livre':row.channel}</td>
      <td>{labels[row.status]??row.status}</td><td>{row.currency&&row.total_minor!=null?`${row.currency} ${(row.total_minor/100).toFixed(2)}`:'—'}</td>
      <td>{invoiceSummary(invoiceResults[row.id])}
        {invoiceResults[row.id]?.invoice?.status==='authorized'&&<span> <button disabled={invoiceBusy}
          onClick={()=>void downloadInvoiceFile('document',[row],'xml')}>XML</button> <button disabled={invoiceBusy}
          onClick={()=>void downloadInvoiceFile('document',[row],'danfe')}>DANFE</button></span>}</td>
      <td><OrderDetails orderId={row.id} externalId={row.external_order_id} organizationId={organizationId}/></td></tr>)}</tbody></table></div>}
  </Surface>;
}
