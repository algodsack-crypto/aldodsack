import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import OrganizationScope from '../organizations/OrganizationScope';
import { fetchAllPages } from '../../lib/fetchAllPages';
import NotificationCenter from '../notifications/NotificationCenter';
import PageHeader from '../../components/PageHeader';
import Surface from '../../components/Surface';

export type Summary = { currency?:string;available?: number; out_of_stock: number; open_orders?: number; unmapped: number;orders?:number;units?:number;returned_units?:number;net_units?:number;gross_revenue_minor?:number;return_value_minor?:number;net_revenue_minor?:number;profit_minor?:number;stock_value_base_minor?:number;low_stock?:number;integration_issues?:number;listings?:number;top_products?:Array<{label:string;units:number}>;top_channels?:Array<{label:string;revenue_minor:number}> };
export type Alert = { kind: 'stockout' | 'unmapped'; entity_key?: string; label: string; detail: string };
type Activity={kind:string;entity_key:string;label:string;detail:string;created_at:string};

export function DashboardCards({ summary }: { summary: Summary }) {
  const cards = summary.orders===undefined ? [
    ['Estoque disponível', summary.available], ['SKUs sem saldo', summary.out_of_stock],['Pedidos em andamento', summary.open_orders], ['Anúncios sem vínculo', summary.unmapped],
  ] : [['Pedidos',summary.orders],['Unidades',summary.units],['Devolvidas',summary.returned_units],['Unidades líquidas',summary.net_units],['Receita bruta',summary.gross_revenue_minor],['Valor devolvido',summary.return_value_minor],['Receita líquida',summary.net_revenue_minor],
    ['Lucro',summary.profit_minor],['Valor do estoque (moeda-base)',summary.stock_value_base_minor],['Estoque baixo',summary.low_stock],['Sem estoque',summary.out_of_stock],
    ['Anúncios',summary.listings],['Anúncios sem vínculo',summary.unmapped],['Problemas de integração',summary.integration_issues]];
  return <>{summary.orders!==undefined&&<p>Moeda dos indicadores financeiros: {summary.currency??'BRL'}</p>}<section className="dashboard-cards metric-grid" aria-label="Visão geral do desempenho">
    {cards.map(([label, value]) => <article className="metric-card" key={label}><strong>{value}</strong><span>{label}</span></article>)}
  </section></>;
}

export function AlertList({ alerts }: { alerts: Alert[] }) {
  const sorted = [...alerts].sort((a, b) => Number(a.kind !== 'stockout') - Number(b.kind !== 'stockout'));
  if (!sorted.length) return <p>Nenhum alerta operacional.</p>;
  return <ul className="alert-list">{sorted.map((alert, index) =>
    <li key={`${alert.kind}-${alert.label}-${index}`}><strong>{alert.label}</strong> — {alert.detail}</li>)}</ul>;
}

function Dashboard({ organizationId }: { organizationId: string }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [activity,setActivity]=useState<Activity[]>([]);
  const [error, setError] = useState('');
  const [minimum,setMinimum]=useState('0'); const [saving,setSaving]=useState(false); const [saved,setSaved]=useState(''); const [revision,setRevision]=useState(0);
  const today=new Date(); const [periodStart,setPeriodStart]=useState(new Date(today.getTime()-29*86_400_000).toISOString().slice(0,10));
  const [periodEnd,setPeriodEnd]=useState(new Date(today.getTime()+86_400_000).toISOString().slice(0,10)); const [channel,setChannel]=useState(''); const [currency,setCurrency]=useState('BRL');
  useEffect(() => {
    let active = true;
    void (async () => {
      try{
        const client=supabase;if (!client) throw new Error();
        const [dashboard, notices,settings,recent] = await Promise.all([
          client.rpc('dashboard_kpis',{org_id:organizationId,period_start:periodStart,period_end:periodEnd,channel_filter:channel||null,currency_filter:currency}),
          fetchAllPages<Alert>((from,to)=>client.from('replenishment_alerts').select('kind,entity_key,label,detail')
            .eq('organization_id', organizationId).order('kind').order('entity_key').range(from,to)),
          client.from('inventory_alert_settings').select('minimum_stock').eq('organization_id',organizationId).maybeSingle(),
          client.from('operational_activity').select('kind,entity_key,label,detail,created_at').eq('organization_id',organizationId)
            .order('created_at',{ascending:false}).order('entity_key').range(0,19),
        ]);
        if (!active) return;
        if (dashboard.error || settings.error || recent.error || !dashboard.data) throw new Error();
        setSummary(dashboard.data as Summary);setAlerts(notices);setActivity((recent.data??[]) as Activity[]);
        setMinimum(String(settings.data?.minimum_stock??0));setError('');
      }catch{if(active)setError('Não foi possível carregar o painel.');}
    })();
    return () => { active = false; };
  }, [organizationId,revision,periodStart,periodEnd,channel,currency]);
  if (error) return <p role="alert">{error}</p>;
  if (!summary) return <p role="status">Carregando painel…</p>;
  async function saveMinimum(){const value=Number(minimum);if(!supabase||!Number.isInteger(value)||value<0)return;
    setSaving(true);setSaved('');const{error:saveError}=await supabase.from('inventory_alert_settings')
      .upsert({organization_id:organizationId,minimum_stock:value});setSaving(false);
    setSaved(saveError?'Não foi possível salvar o estoque mínimo.':'Estoque mínimo salvo.');if(!saveError)setRevision(current=>current+1);}
  return <><Surface title="Período e filtros" description="Refine os indicadores por data, canal e moeda."><div className="filters toolbar"><label>Data inicial<input type="date" value={periodStart} onChange={e=>setPeriodStart(e.target.value)}/></label>
    <label>Data final (exclusiva)<input type="date" value={periodEnd} onChange={e=>setPeriodEnd(e.target.value)}/></label>
    <label>Canal<select value={channel} onChange={e=>setChannel(e.target.value)}><option value="">Todos</option><option value="ML">Mercado Livre</option><option value="Shopee">Shopee</option></select></label>
    <label>Moeda<select value={currency} onChange={e=>setCurrency(e.target.value)}><option value="BRL">BRL</option><option value="USD">USD</option><option value="EUR">EUR</option></select></label></div></Surface>
    <Surface title="Visão geral" description="Indicadores consolidados do período selecionado."><DashboardCards summary={summary}/></Surface>
    {(summary.top_products?.length || summary.top_channels?.length) ? <div className="dashboard-panels">
      {summary.top_products?.length?<Surface title="Produtos mais vendidos"><ol>{summary.top_products.map(item=><li key={item.label}>{item.label}: {item.units}</li>)}</ol></Surface>:null}
      {summary.top_channels?.length?<Surface title="Canais"><ol>{summary.top_channels.map(item=><li key={item.label}>{item.label}: {item.revenue_minor} centavos</li>)}</ol></Surface>:null}
    </div> : null}
    <Surface title="Alertas operacionais" description="Ajuste o limite e acompanhe itens que precisam de ação."><div className="filters"><label>Estoque mínimo
    <input type="number" min="0" step="1" value={minimum} disabled={saving} onChange={event=>setMinimum(event.target.value)}/></label>
    <button disabled={saving||!/^\d+$/.test(minimum)} onClick={()=>void saveMinimum()}>Salvar mínimo</button></div>
    {saved&&<p role="status">{saved}</p>}<AlertList alerts={alerts}/></Surface><Surface title="Atividade recente">
    {activity.length?<ul className="alert-list">{activity.map(item=><li key={`${item.kind}:${item.entity_key}`}><strong>{item.label}</strong> — {item.detail}</li>)}</ul>
      :<p>Nenhuma atividade recente.</p>}</Surface><NotificationCenter organizationId={organizationId}/></>;
}

export default function DashboardPage({ compact = false }: { compact?: boolean }) {
  return <>{!compact&&<PageHeader eyebrow="Visão geral" title="Painel executivo" description="Acompanhe vendas, estoque, canais e alertas em uma visão consolidada." />}<OrganizationScope>{id => <Dashboard key={id} organizationId={id} />}</OrganizationScope></>;
}
