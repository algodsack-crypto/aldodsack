import { useEffect, useRef, useState } from 'react';
import Dialog from '../../components/Dialog';
import Icon from '../../components/Icon';
import PageHeader from '../../components/PageHeader';
import Surface from '../../components/Surface';
import StatusBadge, { type StatusTone } from '../../components/StatusBadge';
import { supabase } from '../../lib/supabase';
import OrganizationScope from '../organizations/OrganizationScope';
import './automations.css';

const definitions = {
  full: { name: 'Mercado Livre FULL', icon: 'full', run: 'Consultar o próximo lote de saldos, vendas, recomendações e movimentações do FULL. Esta ação apenas consulta o Mercado Livre.' },
  invoices: { name: 'Emissão de NF-e', icon: 'orders', run: 'Solicitar a emissão de notas reais para pedidos aptos. O limite de 50 pedidos por ciclo inclui as emissões automáticas. Pedidos em processamento ficam de fora.' },
  orders: { name: 'Sincronização de pedidos', icon: 'sync', run: 'Adicionar à fila uma consulta das vendas criadas nos últimos 10 minutos.' },
  stock: { name: 'Atualização de estoque', icon: 'inventory', run: 'Enviar até 50 anúncios para conferência. O saldo do ERP poderá ser publicado no Mercado Livre.' },
  recovery: { name: 'Recuperação de pedidos', icon: 'archive', run: 'Verificar até 10 pedidos pendentes de integração. Só entram na fila os que já podem ser integrados.' },
} as const;
type Kind = keyof typeof definitions;
type Command = 'run' | 'pause' | 'resume';
type Routine = {
  kind: Kind; minutes: number; paused: boolean; running: boolean; scheduled: boolean; configured: boolean;
  stalled: boolean; used: number; waiting: number; last: string | null; next: string | null; total: number | null; errors: number;
};
type Entry = { kind: Kind; at: string; total: number; errors: number; event: Command | 'completed' | 'timeout' };
type Account = { id: string; name: string; canManage: boolean; connected: boolean; routines: Routine[]; history: Entry[] };
type Center = { now: string; accounts: Account[] };
const titles = { run: 'Executar agora', pause: 'Pausar', resume: 'Retomar' };
const events = { run: 'Execução solicitada', pause: 'Pausada', resume: 'Retomada', completed: 'Concluída', timeout: 'Sem confirmação' };
const zone = 'America/Sao_Paulo';
const date = new Intl.DateTimeFormat('pt-BR', { timeZone: zone, day: '2-digit', month: '2-digit' });
const time = new Intl.DateTimeFormat('pt-BR', { timeZone: zone, hour: '2-digit', minute: '2-digit', second: '2-digit' });
function stamp(value: string, now: string) {
  const at = new Date(value);
  const day = date.format(at);
  return <time dateTime={value}>{day !== date.format(new Date(now)) && day+' · '}{time.format(at)}</time>;
}

function health(r: Routine, connected: boolean, now: string): [StatusTone, string] {
  if (!connected) return ['critical', 'Desconectada'];
  if (r.paused) return ['neutral', 'Pausada'];
  if (!r.configured) return ['warning', 'Verificar configuração'];
  if (!r.scheduled) return ['critical', 'Sem agendamento'];
  if (r.stalled) return ['critical', 'Sem confirmação'];
  if (r.running) return ['info', 'Em execução'];
  if (r.errors) return ['warning', 'Com falhas'];
  if (r.last && (r.kind === 'invoices' || r.kind === 'recovery') &&
    Date.parse(now)-Date.parse(r.last) > 2*r.minutes*60000) return ['warning', 'Atrasada'];
  return ['success', 'Ativa'];
}

function canCommand(r: Routine, command: Command) {
  if (command === 'pause') return !r.paused;
  if (command === 'resume') return r.paused && r.configured;
  return !r.paused && r.configured && !((r.kind === 'full' && r.running) || r.kind === 'invoices' && (r.running || r.used >= 50));
}

function volume(kind: Kind, n: number) {
  if (kind === 'full') return n === 1 ? '1 saldo conferido' : n+' saldos conferidos';
  if (kind === 'invoices') return n === 1 ? '1 pedido enviado' : n+' pedidos enviados';
  if (kind === 'recovery') return n === 1 ? '1 pedido na fila' : n+' pedidos na fila';
  return n === 1 ? '1 tarefa' : n+' tarefas';
}

function History({ account, now }: { account: Account; now: string }) {
  const [kind, setKind] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [limit, setLimit] = useState(8);
  const list = account.history.filter(e => (!kind || e.kind === kind) && (!errorsOnly || e.errors > 0));
  return <Surface title="Histórico de atividades" description="Até 30 registros por rotina. Pedidos e estoque são agrupados por minuto."
    actions={<div className="auto-filters">
      <select aria-label="Filtrar histórico por rotina" value={kind} onChange={e => {setKind(e.target.value);setLimit(8)}}>
        <option value="">Todas as rotinas</option>
        {account.routines.map(r => <option key={r.kind} value={r.kind}>{definitions[r.kind].name}</option>)}
      </select>
      <button className="secondary" aria-pressed={errorsOnly} onClick={() => {setErrorsOnly(!errorsOnly);setLimit(8)}}>Só falhas</button>
    </div>}>
    {!list.length ? <p>{errorsOnly ? 'Nenhuma falha nos registros exibidos.' : 'Ainda não há atividades para esta seleção.'}</p> :
      <div className="table-scroll"><table><thead><tr><th>Horário</th><th>Rotina</th><th>Evento</th><th>Resultado</th></tr></thead>
        <tbody>{list.slice(0, limit).map((e, i) => <tr key={e.at+e.kind+i}>
          <td>{stamp(e.at,now)}</td><td>{definitions[e.kind].name}</td>
          <td><StatusBadge tone={e.errors ? 'critical' : e.event === 'completed' ? 'success' : 'neutral'}>
            {e.errors && e.event==='completed' ? 'Com falhas' : events[e.event]}</StatusBadge></td>
          <td>{e.event==='timeout' ? 'Verifique a fila antes de tentar novamente.' : e.event==='completed' ?
            volume(e.kind,e.total)+(e.errors?' · '+e.errors+(e.errors===1?' falha':' falhas'):'') : 'Ação manual'}</td>
        </tr>)}</tbody></table></div>}
    {list.length>limit && <button className="secondary auto-more" onClick={() => setLimit(limit+12)}>Mostrar mais</button>}
  </Surface>;
}

export function AutomationWorkspace({ org }: { org: string }) {
  const [data,setData]=useState<Center>();
  const [selected,setSelected]=useState('');
  const [loading,setLoading]=useState(true);
  const [failed,setFailed]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const [action,setAction]=useState<{account:string;kind:Kind;command:Command}>();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const sending=useRef(false);
  useEffect(()=>{
    let alive=true;
    let controller:AbortController|undefined;
    let timer:ReturnType<typeof setTimeout>;
    async function load(){
      if (!alive || controller || document.hidden) return;
      clearTimeout(timer);
      controller=new AbortController();
      const timeout=setTimeout(()=>controller?.abort(),12000);
      try {
        if(!supabase) throw Error();
        const {data:result,error}=await supabase.rpc('automation_center_v2',{org_id:org}).abortSignal(controller.signal);
        if(error||!Array.isArray(result?.accounts))throw Error();
        if(alive){setData(result);setFailed(false)}
      } catch { if(alive)setFailed(true) }
      finally {
        clearTimeout(timeout);
        controller=undefined;
        if(alive){setLoading(false);timer=setTimeout(load,15000)}
      }
    }
    void load();
    document.addEventListener('visibilitychange',load);
    return ()=>{alive=false;clearTimeout(timer);controller?.abort();document.removeEventListener('visibilitychange',load)};
  },[org,refresh]);
  const account=data?.accounts.find(a=>a.id===selected)??data?.accounts[0];
  const target=account?.id===action?.account?account?.routines.find(r=>r.kind===action?.kind):undefined;
  const allowed = action && target && account?.canManage && account.connected &&
    !failed && !loading && !busy && canCommand(target, action.command);
  function reload(){setLoading(true);setRefresh(i=>i+1)}
  async function confirm(){
    if(!allowed || !account || !action || !supabase || sending.current)return;
    sending.current=true;
    setBusy(true);
    setMessage('');
    try{
      const {data:result,error}=await supabase.rpc(action.kind==='full'?'full_action':'automation_action',{
        org_id:org,account_id:account.id,...(action.kind==='full'?{}:{routine:action.kind}),command:action.command
      }).abortSignal(AbortSignal.timeout(20000));
      if(error) {
        setMessage(error.code==='22023'?error.message:'Não foi possível confirmar a ação. Confira o histórico antes de repetir.');
      } else {
        const name=definitions[action.kind].name;
        setMessage(action.command!=='run'?name+(action.command==='pause'?' pausada.':' retomada.'):
          action.kind==='invoices'?'Verificação de NF-e solicitada. Acompanhe o histórico.':
          result?.queued?name+' · '+result.queued+' tarefa(s) na fila.':'Nenhuma nova tarefa foi adicionada à fila.');
      }
    }catch{setMessage('Sem confirmação do servidor. Confira o histórico antes de repetir.')}
    finally{sending.current=false;setBusy(false);setAction(undefined);reload()}
  }
  return <div className="operational-page automation-center">
    <PageHeader eyebrow="Operação" title="Central de automações"
      description="Rotinas do Mercado Livre executadas no servidor, mesmo com o computador desligado."
      meta={data&&<span className={'auto-live'+(failed?' stale':'')}>Atualizado às {stamp(data.now,data.now)} · Brasília · Consulta a cada 15 s</span>}>
      <button className="secondary" disabled={loading||busy} onClick={reload}><Icon name="sync" size={16}/>{loading?'Atualizando…':'Atualizar'}</button>
    </PageHeader>
    {failed&&<p role="alert">Falha ao consultar o servidor. {data&&'Os dados exibidos podem estar desatualizados. '}Nova tentativa em 15 segundos.</p>}
    {message&&<p role="status">{message}</p>}
    {data&&!account&&<p>Nenhuma conta do Mercado Livre vinculada a esta organização.</p>}
    {account&&data&&<>
      <Surface className="auto-routines" title="Rotinas" description={account.canManage?'Ações manuais exigem confirmação.':'Você tem acesso de consulta.'}
        actions={data.accounts.length>1?<select aria-label="Conta Mercado Livre" value={account.id} disabled={busy}
          onChange={e=>{setSelected(e.target.value);setMessage('')}}>{data.accounts.map(a=><option value={a.id} key={a.id}>{a.name}</option>)}</select>:<strong>{account.name}</strong>}>
        {account.routines.map(r=>{
          const def=definitions[r.kind];
          const [tone,status]=health(r,account.connected,data.now);
          const unavailable=busy||loading||failed||!account.connected;
          const toggle=r.paused?'resume':'pause';
          return <article className="auto-row" key={r.kind} aria-label={def.name}>
            <div className="auto-name"><span className="auto-icon"><Icon name={def.icon}/></span>
              <div><h3>{def.name}</h3><small>{r.minutes===1?'A cada minuto':'A cada '+r.minutes+' minutos'}
                {r.kind==='invoices'&&' · '+r.used+'/50 pedidos no ciclo'}</small></div>
            </div>
            <div><StatusBadge tone={tone}>{status}</StatusBadge>
              {r.waiting>0&&<small>{r.waiting} {r.kind==='invoices'?'em acompanhamento':'na fila'}</small>}
              {r.errors>0&&<small>{r.errors} falha(s) na última rodada</small>}</div>
            <div><small>Última atividade</small>{r.last?stamp(r.last,data.now):'—'}
              {r.total!=null&&<small>{volume(r.kind,r.total)}</small>}</div>
            <div><small>Próxima verificação</small>{r.next?stamp(r.next,data.now):'—'}</div>
            {account.canManage&&<div className="auto-buttons">
              <button className="secondary" disabled={unavailable||!canCommand(r,toggle)}
                onClick={()=>setAction({account:account.id,kind:r.kind,command:toggle})}>{titles[toggle]}</button>
              <button disabled={unavailable||!canCommand(r,'run')}
                onClick={()=>setAction({account:account.id,kind:r.kind,command:'run'})}>Executar agora</button>
            </div>}
          </article>;
        })}
      </Surface>
      <History key={account.id} account={account} now={data.now}/>
      {action&&target&&<Dialog open title={titles[action.command]+' · '+definitions[target.kind].name} onClose={()=>{if(!sending.current)setAction(undefined)}}>
        <p>Conta <strong>{account.name}</strong></p>
        <p>{action.command==='run'?definitions[target.kind].run:action.command==='pause'?
          'A pausa bloqueia novas tarefas desta rotina. As solicitações já enviadas ao Mercado Livre continuam em processamento.':
          'A rotina voltará a funcionar automaticamente no servidor.'}</p>
        {target.kind==='invoices'&&action.command!=='pause'&&<p>A emissão vale para todas as datas de despacho liberadas pelo Mercado Livre.</p>}
        {!allowed&&!busy&&<p role="alert">A ação ficou indisponível. Feche e confira o estado da rotina.</p>}
        <div className="auto-buttons"><button className="secondary" disabled={busy} onClick={()=>setAction(undefined)}>Cancelar</button>
          <button disabled={!allowed} onClick={()=>void confirm()}>{busy?'Aguarde…':'Confirmar'}</button></div>
      </Dialog>}
    </>}
  </div>;
}

export default function AutomationsPage(){
  return <OrganizationScope>{id=><AutomationWorkspace key={id} org={id}/>}</OrganizationScope>;
}
