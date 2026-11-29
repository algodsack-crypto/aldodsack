import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import OrganizationScope from '../organizations/OrganizationScope';
import { fetchAllPages } from '../../lib/fetchAllPages';

export type Summary = { available: number; out_of_stock: number; open_orders: number; unmapped: number };
export type Alert = { kind: 'stockout' | 'unmapped'; entity_key?: string; label: string; detail: string };
type Activity={kind:string;entity_key:string;label:string;detail:string;created_at:string};

export function DashboardCards({ summary }: { summary: Summary }) {
  const cards = [
    ['Estoque disponível', summary.available], ['SKUs sem saldo', summary.out_of_stock],
    ['Pedidos em andamento', summary.open_orders], ['Anúncios sem vínculo', summary.unmapped],
  ];
  return <section className="dashboard-cards" aria-label="Indicadores operacionais">
    {cards.map(([label, value]) => <article key={label}><strong>{value}</strong><span>{label}</span></article>)}
  </section>;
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
  useEffect(() => {
    let active = true;
    void (async () => {
      try{
        const client=supabase;if (!client) throw new Error();
        const [dashboard, notices,settings,recent] = await Promise.all([
          client.from('operational_dashboard').select('available,out_of_stock,open_orders,unmapped').eq('organization_id', organizationId).maybeSingle(),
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
  }, [organizationId,revision]);
  if (error) return <p role="alert">{error}</p>;
  if (!summary) return <p role="status">Carregando painel…</p>;
  async function saveMinimum(){const value=Number(minimum);if(!supabase||!Number.isInteger(value)||value<0)return;
    setSaving(true);setSaved('');const{error:saveError}=await supabase.from('inventory_alert_settings')
      .upsert({organization_id:organizationId,minimum_stock:value});setSaving(false);
    setSaved(saveError?'Não foi possível salvar o estoque mínimo.':'Estoque mínimo salvo.');if(!saveError)setRevision(current=>current+1);}
  return <><DashboardCards summary={summary}/><h2>Alertas</h2><div className="filters"><label>Estoque mínimo
    <input type="number" min="0" step="1" value={minimum} disabled={saving} onChange={event=>setMinimum(event.target.value)}/></label>
    <button disabled={saving||!/^\d+$/.test(minimum)} onClick={()=>void saveMinimum()}>Salvar mínimo</button></div>
    {saved&&<p role="status">{saved}</p>}<AlertList alerts={alerts}/><h2>Atividade recente</h2>
    {activity.length?<ul className="alert-list">{activity.map(item=><li key={`${item.kind}:${item.entity_key}`}><strong>{item.label}</strong> — {item.detail}</li>)}</ul>
      :<p>Nenhuma atividade recente.</p>}</>;
}

export default function DashboardPage() {
  return <><h1>Painel operacional</h1><OrganizationScope>{id => <Dashboard key={id} organizationId={id} />}</OrganizationScope></>;
}
