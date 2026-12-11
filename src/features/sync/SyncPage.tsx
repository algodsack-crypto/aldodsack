import { useEffect,useState } from 'react';
import OrganizationScope from '../organizations/OrganizationScope';
import { supabase } from '../../lib/supabase';
import { useOrganizationRole } from '../../lib/useOrganizationRole';
import { canPerform,type BusinessRole } from '../../lib/permissions';
import PageHeader from '../../components/PageHeader';
import Surface from '../../components/Surface';

type SyncJob={id:string;channel:string;account_name?:string;status:string;kind?:string;job_kind?:string;attempt:number;
  next_attempt_at?:string;available_at?:string;error_message?:string;last_error_message?:string};
type SyncConflict={id:string;channel:string;account_name?:string;status:string;central_quantity:number;
  external_quantity:number;source_version:number};
type Health={channel:string;account_name:string;connection_status:string;pending:number;processing:number;
  confirmed:number;dead_letter:number;conflicts:number};

const statusLabels:Record<string,string>={pending:'Aguardando processamento',leased:'Reservada pelo processador',
  processing:'Em processamento',confirmed:'Confirmada',dead_letter:'Falha permanente',conflict:'Conflito',
  superseded:'Substituída por versão mais recente'};

export function SyncDashboard({jobs,conflicts,health=[],role,onRetry,onResolve}:{jobs:SyncJob[];conflicts:SyncConflict[];
  health?:Health[];role:BusinessRole;onRetry?:(id:string)=>void;onResolve?:(id:string,resolution:'central',version:number)=>void}){
  return <div className="operational-page"><PageHeader eyebrow="Canais" title="Sincronização dos marketplaces"
    description="Acompanhe conexões, tarefas pendentes e divergências entre o ERP e os canais."/>
    <Surface title="Saúde das conexões" description="Visão atual de cada conta integrada."><div className="summary-grid">{health.map(item=><article key={`${item.channel}-${item.account_name}`}><h3>{item.account_name}</h3>
      <p>{item.channel} · {item.connection_status}</p><p>Pendentes: {item.pending} · Processando: {item.processing}</p>
      <p>Confirmadas: {item.confirmed} · Falhas: {item.dead_letter} · Conflitos: {item.conflicts}</p></article>)}</div></Surface>
    <Surface title="Fila e histórico" description="Tentativas recentes e tarefas que exigem atenção.">{jobs.length?<div className="table-scroll"><table><thead><tr><th>Canal/conta</th><th>Operação</th>
      <th>Situação</th><th>Tentativa</th><th>Próxima tentativa</th><th>Detalhe</th><th>Ação</th></tr></thead><tbody>
      {jobs.map(job=><tr key={job.id}><td>{job.channel} · {job.account_name??'Conta'}</td><td>{job.kind??job.job_kind??'Sincronização'}</td>
        <td>{statusLabels[job.status]??job.status}</td><td>{job.attempt}</td><td>{job.next_attempt_at??job.available_at??'—'}</td>
        <td>{job.error_message??job.last_error_message??'—'}</td><td><button disabled={!canPerform(role,'sync','retry')||job.status!=='dead_letter'}
          onClick={()=>onRetry?.(job.id)}>Tentar novamente</button></td></tr>)}</tbody></table></div>:<p>Nenhuma tarefa de sincronização.</p>}</Surface>
    <Surface title="Conflitos" description="O estoque central do ERP permanece como referência.">{conflicts.length?conflicts.map(conflict=><article className="conflict-card" key={conflict.id}><h3>{conflict.channel} · {conflict.account_name??'Conta'}</h3>
      <p>Estoque central: {conflict.central_quantity}</p><p>Estoque no marketplace: {conflict.external_quantity}</p>
      <button disabled={!canPerform(role,'sync','resolve')} onClick={()=>onResolve?.(conflict.id,'central',conflict.source_version)}>Manter estoque central</button>
    </article>):<p>Nenhum conflito aberto.</p>}</Surface></div>;
}

function Workspace({organizationId}:{organizationId:string}){
  const role=useOrganizationRole(organizationId);const [jobs,setJobs]=useState<SyncJob[]>([]);
  const [conflicts,setConflicts]=useState<SyncConflict[]>([]);const [health,setHealth]=useState<Health[]>([]);
  const [message,setMessage]=useState('Carregando sincronização…');
  async function load(){const client=supabase;if(!client)return;setMessage('Carregando sincronização…');
    const [jobResult,conflictResult,healthResult,accountResult]=await Promise.all([
      client.from('sync_jobs').select('id,channel,account_id,job_kind,status,attempt,available_at,last_error_message').eq('organization_id',organizationId)
        .neq('job_kind','inbox').order('updated_at',{ascending:false}).limit(100),
      client.from('sync_conflicts').select('id,channel,account_id,status,central_quantity,external_quantity,source_version').eq('organization_id',organizationId)
        .eq('status','open').order('created_at',{ascending:false}).limit(100),
      client.rpc('sync_connection_health',{org_id:organizationId}),
      client.from('marketplace_accounts').select('id,name').eq('organization_id',organizationId)]);
    const names=new Map((accountResult.data??[]).map(item=>[item.id,item.name]));
    if(jobResult.error||conflictResult.error||healthResult.error){setMessage('Não foi possível carregar a sincronização.');return}
    setJobs((jobResult.data??[]).map(item=>({...item,account_name:names.get(item.account_id)})) as SyncJob[]);
    setConflicts((conflictResult.data??[]).map(item=>({...item,account_name:names.get(item.account_id)})) as SyncConflict[]);
    setHealth((healthResult.data??[]) as Health[]);setMessage('');
  }
  useEffect(()=>{void load()},[organizationId]);
  async function retry(id:string){const {error}=await supabase!.rpc('retry_sync_job',{org_id:organizationId,job_id:id});
    setMessage(error?'Não foi possível tentar novamente.':'Tarefa liberada para nova tentativa.');if(!error)await load()}
  async function resolve(id:string,resolution:'central',version:number){const {error}=await supabase!.rpc('resolve_sync_conflict',
    {org_id:organizationId,conflict_id:id,resolution,expected_source_version:version});
    setMessage(error?'Não foi possível resolver o conflito.':'Conflito resolvido e auditado.');if(!error)await load()}
  return <>{message&&<p role="status">{message}</p>}<SyncDashboard jobs={jobs} conflicts={conflicts} health={health} role={role}
    onRetry={id=>void retry(id)} onResolve={(id,resolution,version)=>void resolve(id,resolution,version)}/></>;
}
export default function SyncPage(){return <OrganizationScope>{id=><Workspace key={id} organizationId={id}/>}</OrganizationScope>}
