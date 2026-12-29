import { useEffect, useMemo, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import PageHeader from '../../components/PageHeader';
import Icon from '../../components/Icon';
import OrganizationScope from '../organizations/OrganizationScope';
import { supabase } from '../../lib/supabase';
import { analyze } from './analysis';
import type { Data } from './types';
import Logistics from './Logistics';
import Records from './Records';
import { Overview, Inventory, Sales, Costs, History } from './Insights';
import './full.css';

const sections={
  overview:'Visão geral',stock:'Estoque FULL',replenish:'Reposição inteligente',eligible:'Produtos elegíveis',
  new:'Novo envio',shipments:'Meus envios',check:'Preparação e conferência',print:'Etiquetas e documentos',
  sales:'Vendas FULL',costs:'Custos e rentabilidade',issues:'Divergências',withdrawals:'Retiradas',
  history:'Histórico de movimentações',settings:'Configurações'
};
type Section=keyof typeof sections;
const links:Partial<Record<Section,string>>={new:'5163',shipments:'5163',check:'5216',print:'5216',costs:'20522',withdrawals:'15999',eligible:'5200'};
const statusNames:Record<string,string>={items:'Anúncios',orders:'Vendas',shipments:'Classificação dos envios',plans:'Sugestões do ML',
  stock:'Estoque',operations:'Movimentações',connection:'Conexão',timeout:'Tempo de consulta',sync:'Sincronização'};
type Account={id:string;name:string;connected:boolean;manage:boolean;admin:boolean;export:boolean};
function openHelp(section:Section){
  const url='https://www.mercadolivre.com.br/ajuda/'+(links[section]??'16958');
  if(isTauri())void openUrl(url);else window.open(url,'_blank','noopener,noreferrer');
}

function Seller({org,account,selector}:{org:string;account:Account;selector:React.ReactNode}){
  const [section,go]=useState<Section>('overview');
  const [refresh,setRefresh]=useState(0);
  const [warning,setWarning]=useState('');
  const [syncing,setSyncing]=useState(false);
  const [reading,setReading]=useState(false);
  const cache=useRef(new Map<Section,{data:Data;time:number}>());
  const [rev,setRev]=useState(0);
  const data=cache.current.get(section)?.data;
  const rows=useMemo(()=>data?analyze(data):[],[data]);
  const current=useMemo(()=>data&&{...data,items:rows},[data,rows]);
  function refreshView(){
    for(const entry of cache.current.values())entry.time=0;
    setRefresh(i=>i+1);
  }
  useEffect(()=>{
    let active=true,controller:AbortController|undefined,timer:ReturnType<typeof setTimeout>;
    const schedule=(delay:number)=>{clearTimeout(timer);timer=setTimeout(load,delay)};
    async function load(){
      if(!active||controller||document.hidden)return;
      setReading(true);
      controller=new AbortController();
      const timeout=setTimeout(()=>controller?.abort(),25000);
      try{
        if(!supabase)throw Error();
        const {data:result,error}=await supabase.rpc('full_data',{org_id:org,account_id:account.id,section}).abortSignal(controller.signal);
        if(error||!Array.isArray(result?.items))throw Error();
        if(!active)return;
        cache.current.set(section,{data:result,time:Date.now()});
        setRev(v=>v+1);
        setWarning('');
        schedule(result.pending?5000:60000);
      }catch{
        if(active){setWarning('Consulta indisponível. Confira a conexão. Os saldos anteriores podem estar desatualizados.');schedule(60000)}
      }finally{clearTimeout(timeout);controller=undefined;if(active)setReading(false)}
    }
    const entry=cache.current.get(section);
    if(!entry||entry.data.pending||Date.now()-entry.time>=30000)void load();
    else {setReading(false);setWarning('');schedule(60000-(Date.now()-entry.time))}
    document.addEventListener('visibilitychange',load);
    return ()=>{active=false;clearTimeout(timer);controller?.abort();document.removeEventListener('visibilitychange',load)};
  },[section,org,account.id,refresh]);
  async function update(){
    if(!supabase||syncing)return;
    setSyncing(true);
    try{
      if(account.manage&&account.connected&&!data?.paused&&!data?.pending){
        const {error}=await supabase.rpc('full_action',{org_id:org,account_id:account.id,command:'run'}).abortSignal(AbortSignal.timeout(15000));
        if(error&&error.code!=='22023')throw Error();
      }
      refreshView();
    }catch{setWarning('Não foi possível solicitar a sincronização. Confira a Central de automações.')}
    finally{setSyncing(false)}
  }
  const props={org,account:account.id,manage:account.manage&&!warning,admin:account.admin&&!warning,refresh:refreshView};
  return <div className="operational-page full-page" data-revision={rev}>
    <PageHeader eyebrow="Operação" title="Mercado Livre FULL"
      description="Acompanhe os saldos nos centros de distribuição e prepare a próxima reposição."
      meta={<div className="full-meta">{selector}
        <span>{!account.connected?'Conta desconectada':data?.paused?'Sincronização pausada':data?.pending?'Sincronizando em segundo plano…':
          data?.last?'Última leitura em '+new Date(data.last).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})+' · Brasília':
          'Aguardando primeira leitura'}</span></div>}>
      <button className="secondary" disabled={syncing||reading} onClick={update}><Icon name="sync" size={16}/>Atualizar</button>
      {account.manage&&<button onClick={()=>go('new')}><Icon name="plus" size={16}/>Novo envio para o FULL</button>}
    </PageHeader>
    <nav aria-label="Seções do Mercado Livre FULL" className="full-nav">
      {(Object.keys(sections) as Section[]).map(id=><button key={id} className="secondary" aria-current={section===id?'page':undefined}
        onClick={()=>go(id)}>{sections[id]}</button>)}
    </nav>
    {warning&&<p role="alert">{warning}</p>}
    {current&&current.errors.length>0&&<p className="full-alert" role="alert">Leitura parcial · {current.errors.map(error=>{
      const [key,code]=error.split(':');
      return (statusNames[key]??key)+(code==='403'?' (acesso negado)':code==='429'?' (limite temporário)':code?' ('+code+')':'');
    }).join(' · ')}. Confira os horários de cada saldo.</p>}
    {!current&&!warning&&<p role="status">Consultando {sections[section].toLowerCase()}…</p>}
    {current&&<>
      <div className="full-context">
        <span>{current.scanned??0} de {current.discovered??0} anúncios consultados · {current.since?'Histórico em carga desde '+current.since.split('-').reverse().join('/'):'Histórico em preparação'}
          {!!current.unknown&&' · '+current.unknown+' vendas aguardando classificação'}</span>
        <button className="secondary" onClick={()=>openHelp(section)}>Orientações no Mercado Livre ↗</button>
      </div>
      {section==='overview'&&<Overview data={current} go={go}/>}
      {(section==='stock'||section==='replenish'||section==='eligible')&&<Inventory key={section} data={current} mode={section} canExport={account.export}/>}
      {(section==='new'||section==='shipments'||section==='check'||section==='print')&&
        <Logistics {...props} section={section} go={go} items={rows} shipments={current.shipments}/>}
      {section==='sales'&&<Sales data={current}/>}
      {section==='costs'&&<Costs data={current}/>}
      {(section==='issues'||section==='withdrawals'||section==='settings'||section==='costs')&&
        <Records key={section} {...props} section={section} data={current}/>}
      {section==='history'&&<History data={current}/>}
    </>}
  </div>;
}

export function FullWorkspace({org}:{org:string}){
  const [accounts,setAccounts]=useState<Account[]>();
  const [retry,setRetry]=useState(0);
  const [error,setError]=useState(false);
  const [selected,setSelected]=useState('');
  useEffect(()=>{
    let active=true;
    setError(false);
    async function load(){
      try{
        if(!supabase)throw Error();
        const result=await supabase.rpc('full_accounts',{org_id:org}).abortSignal(AbortSignal.timeout(15000));
        if(result.error||!Array.isArray(result.data))throw Error();
        if(active)setAccounts(result.data);
      }catch{if(active)setError(true)}
    }
    void load();
    return ()=>{active=false};
  },[org,retry]);
  const account=accounts?.find(a=>a.id===selected)??accounts?.[0];
  if(!account)return <><PageHeader eyebrow="Operação" title="Mercado Livre FULL"/>
    <p role="status">{error?'Falha ao carregar as contas.':accounts?'Nenhuma conta Mercado Livre disponível para este acesso.':'Carregando contas…'}</p>
    <button onClick={()=>setRetry(i=>i+1)}>Atualizar</button></>;
  return <Seller key={account.id} org={org} account={account} selector={accounts!.length===1?<strong>{account.name}</strong>:
    <select aria-label="Conta Mercado Livre" value={account.id} onChange={e=>setSelected(e.target.value)}>
      {accounts!.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
    </select>}/>;
}
export default function FullPage(){
  return <OrganizationScope>{org=><FullWorkspace key={org} org={org}/>}</OrganizationScope>;
}
