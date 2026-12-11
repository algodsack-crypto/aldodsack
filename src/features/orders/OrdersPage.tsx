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
    {message?<p role="status">{message}</p>:<div className="table-scroll"><table><thead><tr><th>Pedido</th><th>Cliente</th><th>Canal</th><th>Situação</th><th>Total</th><th>Detalhes</th></tr></thead>
      <tbody>{orders.map(row=><tr key={row.id}><td>{row.external_order_id}</td><td>{row.customer_name??'—'}</td><td>{row.channel==='ML'?'Mercado Livre':row.channel}</td>
      <td>{labels[row.status]??row.status}</td><td>{row.currency&&row.total_minor!=null?`${row.currency} ${(row.total_minor/100).toFixed(2)}`:'—'}</td>
      <td><OrderDetails orderId={row.id} externalId={row.external_order_id} organizationId={organizationId}/></td></tr>)}</tbody></table></div>}
  </Surface>;
}
