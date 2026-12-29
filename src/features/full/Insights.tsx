import { useMemo, useState } from 'react';
import Surface from '../../components/Surface';
import StatusBadge from '../../components/StatusBadge';
import { downloadSpreadsheet } from '../../lib/spreadsheet';
import { analyze, day, finances, leadDays } from './analysis';
import type { Data, Item, Sale } from './types';

const currency=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
const number=new Intl.NumberFormat('pt-BR',{maximumFractionDigits:1});
const money=(n?:number|null)=>n==null?'—':currency.format(n/100);
const fmt=(n?:number|null,s='')=>n==null?'—':number.format(n)+s;
const stamp=(at:string)=>new Date(at).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'});
const date=(d:string)=>d.split('-').reverse().join('/');
const names:Record<string,string>={unknown:'Sem previsão',critical:'Crítico',low:'Repor',watch:'Atenção',ok:'Saudável',excess:'Excesso'};
const unique=(rows:Item[])=>Array.from(new Map(rows.filter(i=>i.inventory).map(i=>[i.inventory,i])).values());
const total=(rows:(number|null)[])=>rows.length&&rows.every(n=>n!=null)?rows.reduce<number>((n,v)=>n+(v??0),0):null;
function Product({item:i}:{item:Item}){
  return <div className="full-product">
    {i.photo&&<img alt="" loading="lazy" referrerPolicy="no-referrer" src={i.photo} width="44" height="44"/>}
    <div><strong>{i.title}</strong><small>{[i.sku,i.variation||i.variant,i.mlb].filter(Boolean).join(' · ')}</small>
      {i.inventory&&<small>FULL {i.inventory}</small>}</div></div>;
}
function Stats({values}:{values:[string,string|number][]}){
  return <div className="full-stats">{values.map(([label,value])=><div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>;
}
function Series({data,title,values}:{data:Data;title:string;values:Map<string,number>}){
  const days=Array.from({length:14},(_,i)=>day(data.now,13-i));
  const peak=Math.max(1,...days.map(d=>Math.abs(values.get(d)??0)));
  return <div className="full-series"><h3>{title}</h3>
    {!values.size?<p>Sem registros no período consultado.</p>:<div className="full-bars">
      {days.map(d=>{
        const n=values.get(d);
        return <div key={d} title={date(d)+' · '+(n??'Sem registro')}><strong>{n??'·'}</strong>
          <b className={n!=null&&n<0?'negative':''} style={{height:Math.max(1,Math.abs(n??0)/peak*74)}}/>
          <small>{d.slice(-2)}</small></div>;
      })}</div>}
    <small>{date(days[0])} a {date(days[13])} · Brasília</small>
  </div>;
}
const countSales=(sales:Sale[])=>new Set(sales.map(s=>s.order)).size;
export function Overview({data,go}:{data:Data;go:(s:'replenish'|'issues'|'shipments'|'costs')=>void}){
  const items=unique(data.items),seen=items.filter(i=>i.observed);
  const now=day(data.now),month=day(data.now,29);
  const sales=data.sales.filter(s=>s.full&&s.day>=month);
  const qty=new Map<string,number>(),movement=new Map<string,number>();
  for(const s of sales)qty.set(s.day,(qty.get(s.day)??0)+s.qty);
  for(const m of data.movements){const d=day(m.at);movement.set(d,(movement.get(d)??0)+m.delta)}
  const counted=(select:(i:Item)=>number|null)=>fmt(total(seen.map(select)));
  const aging=seen.filter(i=>i.positiveSince&&i.positiveSince<=day(data.now,data.settings.aging)).length;
  const storage=data.tickets.filter(t=>t.kind==='cost'&&t.category==='Armazenagem'&&t.state!=='cancelled'&&t.due>=month&&t.due<=now);
  const critical=seen.filter(i=>i.risk==='critical');
  const issues=data.tickets.filter(t=>t.kind==='issue'&&t.state==='open');
  const valid=data.since||sales.length;
  return <>
    <Surface title="Estoque nos centros de distribuição" description={seen.length+' de '+items.length+' códigos FULL com saldo consultado. Cada código entra uma vez.'}
      actions={<button className="secondary" onClick={()=>go('replenish')}>Planejar reposição →</button>}>
      <Stats values={[
        ['Produtos FULL',items.length||'—'],['Unidades armazenadas',counted(i=>i.total)],['Disponíveis',counted(i=>i.available)],
        ['Indisponíveis',counted(i=>i.unavailable)],['Reservadas para transferência',counted(i=>i.details.transfer??0)],
        ['Em processamento',counted(i=>i.details.internal_process??0)],['Em retirada',counted(i=>i.details.withdrawal??0)],
        ['Em trânsito · ERP',items.reduce((n,i)=>n+i.transit,0)],['Sem estoque',seen.length?seen.filter(i=>!i.available).length:'—'],
        ['Estoque crítico',seen.length?critical.length:'—'],['Valor a custo · estimado',money(total(seen.map(i=>!i.total?0:i.cost==null?null:i.total*i.cost)))],
        ['Revisar permanência',seen.length?aging:'—']
      ]}/>
      <small>A permanência considera dias seguidos com saldo positivo observado. Não comprova a idade de cada unidade ou uma cobrança.</small>
    </Surface>
    <Surface title="Vendas e movimentações" description="Pedidos pagos e variação do saldo disponível nas leituras sincronizadas."
      actions={<button className="secondary" onClick={()=>go('costs')}>Ver custos →</button>}>
      <Stats values={[
        ['Hoje',valid?countSales(sales.filter(s=>s.day===now)):'—'],['Ontem',valid?countSales(sales.filter(s=>s.day===day(data.now,1))):'—'],
        ['Últimos 7 dias',valid?countSales(sales.filter(s=>s.day>=day(data.now,6))):'—'],['Últimos 30 dias',valid?countSales(sales):'—'],
        ['Faturamento · 30 dias',money(total(sales.map(s=>s.gross)))],['Armazenagem lançada · 30 dias',money(total(storage.map(t=>t.value)))]
      ]}/>
      <div className="full-charts"><Series data={data} title="Unidades vendidas" values={qty}/><Series data={data} title="Variação líquida em unidades" values={movement}/></div>
    </Surface>
    <Surface title="Acompanhamento" description={data.alerts?.length?'Resumo diário · '+data.alerts.join(' · '):'Os avisos diários são gerados no servidor.'}>
      <div className="full-meta"><button className="secondary" onClick={()=>go('issues')}>{issues.length} ocorrências abertas</button>
        <button className="secondary" onClick={()=>go('shipments')}>{data.shipments.filter(s=>!['finished','cancelled'].includes(s.status)).length} remessas em andamento</button>
        {critical.length>0&&<button onClick={()=>go('replenish')}>Ver itens críticos</button>}</div>
    </Surface>
  </>;
}

function Pager({count,page,change}:{count:number;page:number;change:(p:number)=>void}){
  return count>40?<div className="full-meta"><button className="secondary" disabled={!page} onClick={()=>change(page-1)}>Anterior</button>
    Página {page+1} de {Math.ceil(count/40)} <button className="secondary" disabled={(page+1)*40>=count} onClick={()=>change(page+1)}>Próxima</button></div>:null;
}

export function Inventory({data,mode,canExport}:{data:Data;mode:'stock'|'replenish'|'eligible';canExport:boolean}){
  const candidates=mode==='eligible',plan=mode==='replenish';
  const [search,query]=useState(''),[filter,setFilter]=useState(''),[sort,order]=useState(candidates?'units':plan?'send':'risk');
  const [page,setPage]=useState(0),[notice,message]=useState('');
  const [days,setDays]=useState(data.settings.days),[period,setPeriod]=useState(data.settings.period);
  const items=useMemo(()=>analyze({...data,settings:{...data.settings,days,period}}),[data,days,period]);
  const ranking=new Map(finances(data,30).filter(s=>!s.full).map(s=>[s.id,s]));
  const fields=(i:Item)=>({
    units:ranking.get(i.id)?.units??0,profit:ranking.get(i.id)?.profit??-Infinity,
    risk:({critical:5,low:4,watch:3,ok:2,excess:1} as Record<string,number>)[i.risk]??0,
    send:i.send??-1,daily:i.daily??-1,available:i.available??-1,coverage:-(i.coverage??Infinity),local:i.local??-1
  } as Record<string,number>)[sort];
  const term=search.trim().toLocaleLowerCase();
  const shown=items.filter(i=>Boolean(i.inventory)!==candidates&&(!filter||(filter==='restricted'?i.restricted:i.risk===filter))&&
    [i.mlb,i.variant,i.inventory,i.sku,i.barcode,i.title,i.variation].some(v=>v?.toLocaleLowerCase().includes(term)))
    .sort((a,b)=>sort==='title'?a.title.localeCompare(b.title):fields(b)-fields(a)||a.id.localeCompare(b.id));
  async function download(){
    const rows=shown.map(i=>({Anúncio:i.mlb,Produto:i.title,SKU:i.sku,Variação:i.variation,ID:i.variant,FULL:i.inventory,
      Local:i.local,Armazenado:i.total,Disponível:i.available,Indisponível:i.unavailable,Transferência:i.details.transfer,
      Trânsito:i.transit,Planejado:i.planned,Média:i.daily,Cobertura:i.coverage,Sugerido:i.send,MercadoLivre:i.suggested,
      Situação:i.restricted?'Restrito':names[i.risk],Cálculo:i.reason,Consulta:i.observed,
      ...(candidates?{Unidades:ranking.get(i.id)?.units,Faturamento:money(ranking.get(i.id)?.gross),Margem:fmt(ranking.get(i.id)?.margin,'%')}:{})}));
    try{await downloadSpreadsheet('xlsx',Object.keys(rows[0]),rows,'mercado-livre-full',{},'FULL');message('Planilha gerada.')}
    catch{message('Não foi possível exportar a planilha.')}
  }
  return <Surface title={candidates?'Candidatos ao FULL':plan?'Reposição inteligente':'Estoque FULL'}
    description={candidates?'Ranking de vendas fora do FULL nos últimos 30 dias. Confirme a elegibilidade, o custo e a capacidade no Mercado Livre.':
      'O envio sugerido respeita o saldo local. A sugestão do Mercado Livre aparece em uma coluna própria.'}
    actions={canExport&&<button disabled={!shown.length} onClick={download}>Exportar Excel</button>}>
    <div className="full-filters">
      <label>Buscar produto<input placeholder="Nome, SKU, MLB ou código FULL" value={search} onChange={e=>{query(e.target.value);setPage(0)}}/></label>
      {!candidates&&<><label>Situação<select value={filter} onChange={e=>{setFilter(e.target.value);setPage(0)}}>
        <option value="">Todas</option>{Object.entries(names).map(([id,name])=><option key={id} value={id}>{name}</option>)}<option value="restricted">Restritos</option></select></label>
      <label>Histórico<select value={period} onChange={e=>{setPeriod(+e.target.value);setPage(0)}}>{[7,15,30,60,90].map(n=><option key={n} value={n}>{n} dias</option>)}</select></label>
      <label>Cobertura desejada<select value={days} onChange={e=>{setDays(+e.target.value);setPage(0)}}>{[7,15,30,45,60].map(n=><option key={n} value={n}>{n} dias</option>)}</select></label></>}
      <label>Ordenar por<select value={sort} onChange={e=>{order(e.target.value);setPage(0)}}>
        {Object.entries({title:'Produto',local:'Estoque local',...(candidates?{units:'Mais vendidos',profit:'Lucro estimado'}:
          {risk:'Urgência',daily:'Maior giro',send:'Maior reposição',coverage:'Menor cobertura',available:'Mais disponíveis'})}).map(([k,v])=><option key={k} value={k}>{v}</option>)}
      </select></label>
    </div>
    <p>{shown.length} resultados {plan&&'· Recebimento estimado em '+leadDays(data)+' dias · Simulação local. Salve os parâmetros em Configurações para usar em novos envios.'}</p>
    {notice&&<p role="status">{notice}</p>}
    {shown.length>0&&<div className="table-scroll"><table><thead><tr><th>Produto e identificação</th><th>Local</th>
      {(candidates?['Vendas (un.)','Faturamento','Margem estimada','Situação']:['Saldo FULL','Disponível','Reservado¹','Indisponível','Trânsito','Média/dia','Cobertura','Enviar','Sugestão ML','Situação','Consulta']).map(t=><th key={t}>{t}</th>)}
    </tr></thead><tbody>{shown.slice(page*40,page*40+40).map(i=>{
      const r=ranking.get(i.id);
      return <tr key={i.id}><td><Product item={i}/>{!candidates&&<details className="full-calculation"><summary>Ver cálculo e saldo</summary>{i.reason}
        {Object.entries(i.details).map(([k,v])=><small key={k}>{k} · {v}</small>)}</details>}</td>
        <td>{fmt(i.local)}</td>{candidates?<><td>{fmt(r?.units)}</td><td>{money(r?.gross)}</td><td>{fmt(r?.margin,'%')}</td>
        <td>{i.restricted?'Restrito':!i.local?'Verificar vínculo e saldo':'Validar no ML'}</td></>:<>
        <td>{fmt(i.total)}</td><td>{fmt(i.available)}</td><td>{fmt(i.observed?i.details.transfer??0:null)}</td>
        <td>{fmt(i.unavailable)}</td><td>{i.transit}</td><td>{fmt(i.daily)}</td><td>{fmt(i.coverage,' dias')}</td>
        <td><strong>{fmt(i.send)}</strong></td><td>{fmt(i.suggested)}</td>
        <td><span className={'full-risk '+i.risk}>{i.restricted?'Restrito':names[i.risk]}</span></td><td>{i.observed?stamp(i.observed):'—'}</td></>}</tr>;
    })}</tbody></table></div>}
    <Pager count={shown.length} page={page} change={setPage}/>
    {!candidates&&<small>¹ Reservas de transferência informadas pelo FULL. O travessão indica informação indisponível.</small>}
  </Surface>;
}

export function Sales({data}:{data:Data}){
  const [days,change]=useState(30),[page,set]=useState(0);
  const sales=data.sales.filter(s=>s.full&&s.day>=day(data.now,days-1));
  const items=new Map(data.items.map(i=>[i.id,i]));
  return <Surface title="Vendas FULL" description="Cada pedido pago conta uma vez. As linhas mostram as variações vendidas."
    actions={<select aria-label="Período de vendas" value={days} onChange={e=>{change(+e.target.value);set(0)}}>
      {[1,7,15,30,60,90].map(n=><option key={n} value={n}>{n===1?'Hoje':n+' dias'}</option>)}</select>}>
    <Stats values={[[ 'Pedidos',countSales(sales)],['Unidades',fmt(total(sales.map(s=>s.qty)))],['Faturamento bruto',money(total(sales.map(s=>s.gross)))]]}/>
    <div className="table-scroll"><table><thead><tr><th>Data</th><th>Pedido</th><th>Produto</th><th>Unidades</th><th>Bruto</th><th>Tarifa de venda</th></tr></thead>
      <tbody>{sales.slice(page*40,page*40+40).map((s,i)=><tr key={s.order+s.id+i}><td>{date(s.day)}</td><td>{s.order}</td>
      <td>{items.get(s.id)?.sku||items.get(s.id)?.title||s.id}</td><td>{s.qty}</td><td>{money(s.gross)}</td><td>{money(s.fee)}</td></tr>)}</tbody></table></div>
    <Pager count={sales.length} page={page} change={set}/>
  </Surface>;
}

export function Costs({data}:{data:Data}){
  const [days,change]=useState(30),[page,set]=useState(0);
  const values=finances(data,days).sort((a,b)=>a.id.localeCompare(b.id)||Number(b.full)-Number(a.full));
  const rows=values.filter(r=>r.full);
  const items=new Map(data.items.map(i=>[i.id,i]));
  return <Surface title="Rentabilidade por anúncio e logística" description="Em reais. Bruto e tarifa de venda vêm dos pedidos. A estimativa usa o custo local atual e os lançamentos manuais. Impostos, fretes e demais despesas sem lançamento ficam fora do cálculo."
    actions={<select aria-label="Período financeiro" value={days} onChange={e=>{change(+e.target.value);set(0)}}>
      {[7,15,30,60,90].map(n=><option key={n} value={n}>{n} dias</option>)}</select>}>
    <Stats values={[
      ['Bruto FULL',money(total(rows.map(r=>r.missing?null:r.gross)))],['Tarifas de venda',money(total(rows.map(r=>r.fees)))],
      ['Receita após tarifas',money(total(rows.map(r=>r.missing||r.fees==null?null:r.gross-r.fees)))],
      ['Aquisição estimada',money(total(rows.map(r=>r.cost)))],['Custos lançados',money(total(rows.map(r=>r.extra)))],
      ['Lucro estimado',money(total(rows.map(r=>r.profit)))]
    ]}/>
    <div className="table-scroll"><table><thead><tr><th>SKU</th><th>Logística</th><th>Unidades</th><th>Bruto</th><th>Tarifas</th><th>Aquisição</th><th>Lançamentos</th><th>Lucro estimado</th><th>Margem</th></tr></thead>
      <tbody>{values.slice(page*40,page*40+40).map(r=><tr key={r.id+String(r.full)}><td>{items.get(r.id)?.sku||r.id}</td>
      <td><StatusBadge tone={r.full?'success':'neutral'}>{r.full?'FULL':'Outras'}</StatusBadge></td><td>{r.units}</td>
      <td>{money(r.missing?null:r.gross)}</td><td>{money(r.fees)}</td><td>{money(r.cost)}</td><td>{money(r.extra)}</td>
      <td>{money(r.profit)}</td><td>{fmt(r.margin,'%')}</td></tr>)}</tbody></table></div>
    <Pager count={values.length} page={page} change={set}/>
    <small>O travessão indica dados insuficientes. Evite lançar novamente as tarifas de venda.</small>
  </Surface>;
}
const eventNames:Record<string,string>={SALE_CONFIRMATION:'Venda confirmada',INBOUND_RECEPTION:'Recebimento',ADJUSTMENT:'Ajuste',
  WITHDRAWAL:'Retirada',RETURN:'Devolução',SALE_CANCELATION:'Cancelamento',SALE_CANCELLATION:'Cancelamento',SALE_RESERVATION:'Reserva de venda'};
export function History({data}:{data:Data}){
  const [term,query]=useState(''),[page,set]=useState(0);
  const names=new Map(data.items.map(i=>[i.inventory,i.sku||i.title]));
  const list=data.movements.filter(m=>[names.get(m.inventory),m.inventory,m.id,m.reference,m.type,eventNames[m.type]]
    .some(v=>v?.toLowerCase().includes(term.trim().toLowerCase())));
  return <Surface title="Movimentações do Mercado Livre" description="Últimas 2.000 operações sincronizadas. A variação se refere ao saldo disponível.">
    <label>Pesquisar por operação, referência ou produto<input value={term} onChange={e=>{query(e.target.value);set(0)}}/></label>
    {!list.length?<p>Nenhuma movimentação para exibir.</p>:<div className="table-scroll"><table>
      <thead><tr><th>Brasília</th><th>Operação</th><th>SKU</th><th>FULL</th><th>Variação</th><th>Após</th><th>Referência</th></tr></thead>
      <tbody>{list.slice(page*40,page*40+40).map(m=><tr key={m.id}><td>{stamp(m.at)}</td><td>{eventNames[m.type]??m.type}<small>{m.id}</small></td>
      <td>{names.get(m.inventory)??'—'}</td><td>{m.inventory}</td><td>{m.delta>0?'+':''}{m.delta}</td><td>{fmt(m.available)}</td>
      <td>{m.reference??'—'}</td></tr>)}</tbody></table></div>}
    <Pager count={list.length} page={page} change={set}/>
  </Surface>;
}
