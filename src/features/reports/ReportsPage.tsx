import { useEffect, useState } from 'react';
import OrganizationScope from '../organizations/OrganizationScope';
import { supabase } from '../../lib/supabase';
import { downloadSpreadsheet } from '../../lib/spreadsheet';
import { useOrganizationRole } from '../../lib/useOrganizationRole';
import { canPerform } from '../../lib/permissions';
import PageHeader from '../../components/PageHeader';
import Surface from '../../components/Surface';
import { collectManagerialOrderPages,downloadManagerialOrdersXml,ManagerialExportError,revealManagerialOrdersXml,
  type ManagerialOrder } from '../../lib/managerialXml';

export type ReportKind='sales'|'profitability'|'inventory'|'sync_health';
type Row=Record<string,unknown>;
const definitions:Record<ReportKind,{title:string;rpc:string;columns:string[]}>= {
  sales:{title:'Vendas',rpc:'report_sales',columns:['period_date','channel','currency','orders','units','returned_units','net_units','gross_revenue_minor','return_value_minor','refunds_minor','net_revenue_minor','fees_minor','freight_minor']},
  profitability:{title:'Rentabilidade',rpc:'report_profitability',columns:['period_date','channel','currency','units','returned_units','net_units','captured_revenue_minor','refunds_minor','return_value_minor','captured_cost_minor','returned_cost_minor','net_cost_minor','profit_minor','margin_percent']},
  inventory:{title:'Estoque e reposição',rpc:'report_inventory',columns:['sku','product','warehouse','sellable_quantity','damaged_quantity','incoming_quantity','average_cost_base_minor','stock_value_base_minor','damaged_value_base_minor','minimum_stock','replenishment_quantity']},
  sync_health:{title:'Saúde da sincronização',rpc:'report_sync_health',columns:['channel','connection_status','job_status','jobs','last_event_at']},
};
const labels:Record<string,string>={period_date:'Data',channel:'Canal',currency:'Moeda',orders:'Pedidos',units:'Unidades',returned_units:'Unidades devolvidas',net_units:'Unidades líquidas',gross_revenue_minor:'Receita bruta (centavos)',return_value_minor:'Valor devolvido (centavos)',refunds_minor:'Reembolsos (centavos)',net_revenue_minor:'Receita líquida (centavos)',fees_minor:'Taxas (centavos)',freight_minor:'Frete (centavos)',captured_revenue_minor:'Receita capturada (centavos)',captured_cost_minor:'Custo capturado (centavos)',returned_cost_minor:'Custo devolvido (centavos)',net_cost_minor:'Custo líquido (centavos)',profit_minor:'Lucro (centavos)',margin_percent:'Margem (%)',sku:'SKU',product:'Produto',warehouse:'Depósito',sellable_quantity:'Quantidade vendável',damaged_quantity:'Quantidade avariada',incoming_quantity:'Quantidade a receber',average_cost_base_minor:'Custo médio (unidades monetárias-base)',stock_value_base_minor:'Valor do estoque (unidades monetárias-base)',damaged_value_base_minor:'Valor avariado (unidades monetárias-base)',minimum_stock:'Estoque mínimo',replenishment_quantity:'Reposição sugerida',connection_status:'Conexão',job_status:'Fila',jobs:'Tarefas',last_event_at:'Último evento'};

export function reportFileRows(rows:Row[],columns:string[]){return rows.map(row=>Object.fromEntries(columns.map(column=>[column,row[column]??''])))}

function Workspace({organizationId}:{organizationId:string}){
  const today=new Date(); const monthAgo=new Date(today); monthAgo.setDate(today.getDate()-30);
  const [kind,setKind]=useState<ReportKind>('sales'); const [start,setStart]=useState(monthAgo.toISOString().slice(0,10));
  const [end,setEnd]=useState(new Date(today.getTime()+86_400_000).toISOString().slice(0,10)); const [channel,setChannel]=useState('');
  const [page,setPage]=useState(0); const [rows,setRows]=useState<Row[]>([]); const [total,setTotal]=useState(0);
  const [exportedXmlPath,setExportedXmlPath]=useState<string|null>(null);
  const [exportingXml,setExportingXml]=useState(false);
  const [message,setMessage]=useState('Carregando relatório…'); const role=useOrganizationRole(organizationId); const pageSize=50;
  const definition=definitions[kind];
  useEffect(()=>{let active=true; void(async()=>{setMessage('Carregando relatório…'); const client=supabase;if(!client)return;
    const {data,error}=await client.rpc(definition.rpc,{org_id:organizationId,period_start:start,period_end:end,
      channel_filter:channel||null,page_limit:pageSize,page_offset:page*pageSize}); if(!active)return;
    const result=(data??[]) as Row[]; if(error){setRows([]);setTotal(0);setMessage('Não foi possível carregar o relatório.');}
    else {setRows(result);setTotal(Number(result[0]?.total_count??0));setMessage(result.length?'':'Nenhum resultado no período.');}})();
    return()=>{active=false}},[organizationId,definition.rpc,start,end,channel,page]);
  async function exportReport(format:'csv'|'xlsx'){
    const client=supabase;if(!client)return; const exported:Row[]=[];
    for(let offset=0;offset<10_000;offset+=500){const {data,error}=await client.rpc(definition.rpc,{org_id:organizationId,
      period_start:start,period_end:end,channel_filter:channel||null,page_limit:500,page_offset:offset});
      if(error){setMessage('Não foi possível exportar o relatório.');return} const batch=(data??[]) as Row[];exported.push(...batch);
      if(batch.length<500)break;
    }
    await downloadSpreadsheet(format,definition.columns,reportFileRows(exported,definition.columns),`relatorio-${kind}`,
      Object.fromEntries(definition.columns.map(c=>[c,labels[c]??c])),'Relatório');
  }
  async function exportManagerialXml(){
    const client=supabase;if(!client||exportingXml)return;setExportingXml(true);setExportedXmlPath(null);
    setMessage('Preparando um XML por pedido e compactando o ZIP…');
    try{const exported=await collectManagerialOrderPages(async(offset,limit)=>{
      const {data,error}=await client.rpc('export_sales_orders',{org_id:organizationId,period_start:start,period_end:end,
        channel_filter:channel||null,page_limit:limit,page_offset:offset});
      if(error)throw error;const page=(data??[]) as {order_data:ManagerialOrder;total_count:number}[];
      return {rows:page.map(row=>row.order_data),total:Number(page[0]?.total_count??0)};
    });
      const result=await downloadManagerialOrdersXml(exported,{start,endExclusive:end,channel:channel||null});
      setExportedXmlPath(result.path);
      setMessage(`ZIP gerencial exportado com ${exported.length} arquivo${exported.length===1?'':'s'} XML.`);
    }catch(error){setMessage(error instanceof ManagerialExportError?error.message:'Não foi possível exportar o ZIP gerencial.');}
    finally{setExportingXml(false)}
  }
  async function revealExportedXml(){
    if(!exportedXmlPath)return;
    try{await revealManagerialOrdersXml(exportedXmlPath)}catch{setMessage('Não foi possível abrir a pasta do ZIP gerencial.');}
  }
  function choose(value:ReportKind){setKind(value);setPage(0)}
  return <Surface title={definition.title} description="Filtre o período, consulte os resultados e exporte os dados."><div className="filters toolbar"><label>Relatório<select value={kind} onChange={e=>choose(e.target.value as ReportKind)}>
    {(Object.keys(definitions) as ReportKind[]).map(key=><option key={key} value={key}>{definitions[key].title}</option>)}</select></label>
    <label>Data inicial<input type="date" value={start} onChange={e=>{setStart(e.target.value);setPage(0)}}/></label>
    <label>Data final (exclusiva)<input type="date" value={end} onChange={e=>{setEnd(e.target.value);setPage(0)}}/></label>
    <label>Canal<select value={channel} onChange={e=>{setChannel(e.target.value);setPage(0)}}><option value="">Todos</option><option value="ML">Mercado Livre</option><option value="Shopee">Shopee</option></select></label>
    <button disabled={!rows.length||!canPerform(role,'reports','export')} onClick={()=>void exportReport('csv')}>Exportar CSV</button>
    <button disabled={!rows.length||!canPerform(role,'reports','export')} onClick={()=>void exportReport('xlsx')}>Exportar XLSX</button>
    {kind==='sales'&&<button disabled={exportingXml||!rows.length||!canPerform(role,'reports','export')}
      onClick={()=>void exportManagerialXml()}>Exportar XML gerencial (ZIP)</button>}</div>
    {message&&<p role="status">{message}</p>}
    {exportedXmlPath&&<button onClick={()=>void revealExportedXml()}>Mostrar arquivo na pasta</button>}
    {!!rows.length&&<div className="table-scroll" tabIndex={0} aria-label={`Resultados de ${definition.title}`}><table><caption>{definition.title}</caption><thead><tr>{definition.columns.map(c=><th scope="col" key={c}>{labels[c]??c}</th>)}</tr></thead>
      <tbody>{rows.map((row,index)=><tr key={`${page}-${index}`}>{definition.columns.map(c=><td key={c}>{String(row[c]??'—')}</td>)}</tr>)}</tbody></table></div>}
    <nav className="pagination" aria-label="Paginação do relatório"><button disabled={page===0} onClick={()=>setPage(p=>p-1)}>Anterior</button>
      <span>Página {page+1} de {Math.max(1,Math.ceil(total/pageSize))}</span><button disabled={(page+1)*pageSize>=total} onClick={()=>setPage(p=>p+1)}>Próxima</button></nav></Surface>;
}

export default function ReportsPage(){return <div className="operational-page"><PageHeader eyebrow="Visão geral" title="Relatórios executivos"
  description="Analise vendas, rentabilidade, estoque e saúde das integrações."/><OrganizationScope>{id=><Workspace key={id} organizationId={id}/>}</OrganizationScope></div>}
