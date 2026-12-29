import { useEffect, useRef, useState } from 'react';
import Dialog from '../../components/Dialog';
import Surface from '../../components/Surface';
import { supabase } from '../../lib/supabase';
import FullPrint from './FullPrint';
import type { Item, Shipment } from './types';
import {
  beforeDispatch, blocked, canScan, fiscal, itemName, newBox, pack, receipt, scanItem,
  statusNames, suggested, transitions, type Packing, type Schedule,
} from './shipmentPlan';
import './logistics.css';

type Section='new'|'shipments'|'check'|'print';
type Props={
  section:Section; org:string; account:string; items:Item[]; shipments:Shipment[];
  manage:boolean; refresh:()=>void; go:(section:Section)=>void;
};
type Command='create'|'status'|'scan';
type Action=(command:Command,payload:{id:string;[field:string]:unknown})=>Promise<boolean>;
type Actions={items:Item[];busy:boolean;act:Action};
type Selected=Actions&{shipment:Shipment;manage:boolean};
const emptySchedule={reference:'',center:'',appointment:''};
const stage=(s:Shipment)=>statusNames[s.status]??s.status;
const name=(s:Shipment)=>s.reference||'Remessa '+s.id.slice(0,8);
const units=(s:Shipment)=>s.lines.reduce((n,l)=>n+l.qty,0);
const checked=(s:Shipment)=>s.lines.reduce((n,l)=>n+l.checked,0);
const when=(at:string)=>new Date(at).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'});

function ScheduleFields({value,change}:{value:Schedule;change:(s:Schedule)=>void}){
  return <fieldset className="lg-fields"><legend>Dados do painel oficial</legend>
    <label>Referência ML<input value={value.reference} onChange={e=>change({...value,reference:e.target.value})}/></label>
    <label>Centro de distribuição<input value={value.center} onChange={e=>change({...value,center:e.target.value})}/></label>
    <label>Data e hora agendadas<input type="datetime-local" value={value.appointment}
      onChange={e=>change({...value,appointment:e.target.value})}/></label>
  </fieldset>;
}

const dimensions={weight:'Peso (kg)',length:'Comprimento (cm)',width:'Largura (cm)',height:'Altura (cm)'} as const;
function NewShipment({items,act,busy}:Actions){
  const [packs,setPacks]=useState<Packing[]>(()=>[newBox(1)]);
  const [active,setActive]=useState(0);
  const [schedule,setSchedule]=useState(emptySchedule);
  const [query,setQuery]=useState('');
  const [onlySelected,setOnlySelected]=useState(false);
  const [error,setError]=useState('');
  const [id]=useState(()=>crypto.randomUUID());
  const {box,quantities}=packs[active];
  const term=query.trim().toLowerCase();
  const filtered=items.filter(i=>(!onlySelected||i.id in quantities)&&
    [itemName(i),i.mlb,i.inventory,i.barcode].some(s=>s?.toLowerCase().includes(term)));
  const total=(p:Packing)=>Object.values(p.quantities).reduce((n,q)=>n+q,0);
  function update(fields:Partial<Packing>){
    setError('');
    setPacks(packs.map((p,i)=>i===active?{...p,...fields}:p));
  }
  function quantity(id:string,qty:number){
    const next={...quantities};
    if(qty===0)delete next[id];else next[id]=qty;
    update({quantities:next});
  }
  function add(){
    let index=packs.length+1;
    while(packs.some(p=>p.box.code===newBox(index).box.code))index++;
    setPacks([...packs,newBox(index)]);
    setActive(packs.length);
    setOnlySelected(false);
    setError('');
  }
  function save(){
    try{
      const payload={id,...schedule,...pack(packs,items)};
      setError('');
      void act('create',payload);
    }catch(e){setError((e as Error).message);}
  }
  return <Surface title="Novo envio" description="Separe os produtos por caixa. O rascunho ainda não reserva saldo."
    actions={<strong>{packs.length} cx · {packs.reduce((n,p)=>n+total(p),0)} un.</strong>}>
    <fieldset className="lg-form" disabled={busy}>
      <ScheduleFields value={schedule} change={setSchedule}/>
      <p className="lg-muted">A referência, o centro e a data podem ser preenchidos até a confirmação do agendamento.</p>
      <div className="lg-row">
        <label>Caixa ativa<select value={active} onChange={e=>setActive(Number(e.target.value))}>
          {packs.map((p,i)=><option key={i} value={i}>{p.box.code||'Caixa '+(i+1)} · {total(p)} un.</option>)}
        </select></label>
        <button className="secondary" onClick={add}>Adicionar caixa</button>
        {packs.length>1&&<button className="secondary" disabled={!!Object.keys(quantities).length}
          onClick={()=>{setPacks(packs.filter((_,i)=>i!==active));setActive(0);setError('');}}>Remover caixa vazia</button>}
      </div>
      <div className="lg-measures">
        <label>Código da caixa<input value={box.code} onChange={e=>update({box:{...box,code:e.target.value}})}/></label>
        {(Object.keys(dimensions) as (keyof typeof dimensions)[]).map(k=>
          <label key={k}>{dimensions[k]}<input type="number" min="0" step="any" value={box[k]||''}
            onChange={e=>update({box:{...box,[k]:Number(e.target.value)}})}/></label>)}
      </div>
      <div className="lg-row">
        <label className="lg-grow">Buscar produto<input type="search" placeholder="SKU, produto, MLB, EAN ou inventário"
          value={query} onChange={e=>setQuery(e.target.value)}/></label>
        <label><input type="checkbox" checked={onlySelected} onChange={e=>setOnlySelected(e.target.checked)}/>Nesta caixa</label>
        <button className="secondary" onClick={()=>{update({quantities:suggested(items,packs,active)});setQuery('');setOnlySelected(true);}}>
          Aplicar todas as sugestões</button>
      </div>
      <p className="lg-muted">As sugestões completam o saldo sugerido na caixa ativa, descontando o que já foi separado em todas as caixas.</p>
      <div className="table-scroll lg-products"><table>
        <thead><tr><th>Produto</th><th>Saldo local</th><th>Sugestão</th><th>Na caixa</th></tr></thead>
        <tbody>{filtered.map(i=>{
          const reason=blocked(i);
          return <tr key={i.id}><td><strong>{itemName(i)}</strong><small>{i.id} · {i.inventory||'Sem inventário'}</small>
            {reason&&<small className="lg-warning">{reason}</small>}</td>
            <td>{i.local??'—'}</td><td>{i.send??'—'}</td>
            <td><input aria-label={'Quantidade de '+itemName(i)} type="number" min="0" step="1" max={i.local??undefined}
              value={quantities[i.id]??''} disabled={!!reason&&!(i.id in quantities)}
              onChange={e=>quantity(i.id,Number(e.target.value))}/></td></tr>;
        })}</tbody>
      </table>{!filtered.length&&<p className="lg-muted">Nenhum produto com estes filtros.</p>}</div>
      <p>Revise as quantidades e medidas. Depois de salvar, a composição das caixas fica fixa.</p>
      {error&&<p role="alert">{error}</p>}
      <div className="lg-row"><button onClick={save}>Salvar rascunho</button></div>
    </fieldset>
  </Surface>;
}

const actionNames:Record<string,string>={
  preparing:'Confirmar preparação',awaiting:'Aguardar agendamento',scheduled:'Confirmar agendamento',
  ready:'Marcar como pronta',transit:'Marcar em trânsito',received:'Registrar chegada',
  checking:'Iniciar conferência no Full',finished:'Finalizar recebimento',discrepancy:'Registrar divergência',
  cancelled:'Cancelar remessa',
};
const consequences:Record<string,string>={
  preparing:'O estoque será reservado no depósito de origem. Confira os produtos e as caixas.',
  scheduled:'Confirme que a referência, o centro e a data correspondem ao agendamento no painel oficial.',
  transit:'Confirme que a carga saiu do depósito. Esta ação dá baixa no estoque reservado e não pode ser desfeita aqui.',
  cancelled:'A remessa será encerrada. Eventuais reservas serão liberadas.',
  finished:'Confirme que todas as unidades foram recebidas pelo Full. O recebimento será encerrado.',
};

function ShipmentDetails({shipment:s,items,busy,manage,act}:Selected){
  const [schedule,setSchedule]=useState<Schedule>({reference:s.reference,center:s.center,appointment:s.appointment});
  const [edits,setEdits]=useState<Record<number,string>>({});
  const [target,setTarget]=useState('');
  const [error,setError]=useState('');
  const catalog=new Map(items.map(i=>[i.id,i]));
  const editable=manage&&beforeDispatch(s.status);
  const receiving=manage&&['transit','received','checking','discrepancy'].includes(s.status);
  const pending=s.lines.reduce((n,l)=>n+l.qty-l.received,0);
  const checkedAll=s.lines.every(l=>l.qty===l.checked);
  const label=(next:string)=>next===s.status?(receiving?'Salvar recebimento parcial':'Salvar agendamento'):
    next==='checking'&&s.status==='discrepancy'?'Retomar conferência':actionNames[next];
  function payload(next:string){
    const change:{id:string;status:string;lines?:Shipment['lines']}={id:s.id,status:next};
    if(next==='cancelled')return change;
    if(editable){
      if(['scheduled','ready','transit'].includes(next)&&
        (!schedule.center.trim()||!schedule.reference.trim()||!schedule.appointment||!Number.isFinite(Date.parse(schedule.appointment))))
        throw Error('Preencha referência ML, centro e data do agendamento.');
      if(next!==s.status&&['preparing','scheduled','ready','transit'].includes(next)){
        for(const line of s.lines){
          const item=catalog.get(line.id);
          if(!item||!item.inventory||item.restricted||fiscal(item)||item.local==null)
            throw Error('Revise o vínculo, o inventário e as pendências do produto '+line.id+'.');
        }
      }
      if(['ready','transit'].includes(next)&&!checkedAll)throw Error('Conclua a leitura de todas as unidades antes do envio.');
      return {...change,...schedule};
    }
    if(receiving){
      const {changes,pending}=receipt(s.lines,edits);
      if(!changes.length&&next===s.status)throw Error('Informe o novo acumulado recebido.');
      if(next==='finished'&&pending)throw Error('Ainda faltam '+pending+' unidades. Registre uma divergência ou confira os totais.');
      if(next==='discrepancy'&&!pending)throw Error('Todas as unidades foram recebidas. Finalize o recebimento.');
      if(changes.length)change.lines=changes;
    }
    return change;
  }
  function ask(next:string){
    try{payload(next);setError('');setTarget(next);}
    catch(e){setError((e as Error).message);}
  }
  async function confirm(){
    try{
      if(await act('status',payload(target)))setEdits({});
      setTarget('');
    }catch(e){setTarget('');setError((e as Error).message);}
  }
  return <>
    <Surface title={name(s)} description={stage(s)+' · Criada em '+when(s.created)}
      actions={<strong>{s.boxes.length} cx · {units(s)} un.</strong>}>
      {editable?<ScheduleFields value={schedule} change={setSchedule}/>:
        <p>{s.center||'Centro não informado'} · {s.appointment?.replace('T',' ')||'Sem agendamento'}</p>}
      <ul className="lg-boxes">{s.boxes.map(b=><li key={b.code}><strong>{b.code}</strong> · {b.weight} kg · {b.length} × {b.width} × {b.height} cm</li>)}</ul>
      {receiving&&<p>Informe o total acumulado recebido em cada caixa, incluindo as entradas anteriores. Faltam {pending} un. no último registro.</p>}
      <div className="table-scroll"><table>
        <thead><tr><th>Caixa</th><th>Produto</th><th>Previsto</th><th>Conferido</th><th>Recebido</th></tr></thead>
        <tbody>{s.lines.map((l,i)=>{
          const item=catalog.get(l.id);
          return <tr key={i}><td>{l.box}</td><td>{item?itemName(item):l.id}
            {item&&fiscal(item)&&<small className="lg-warning">Pendência fiscal</small>}
            {item?.restricted&&<small className="lg-warning">Produto restrito</small>}</td><td>{l.qty}</td><td>{l.checked}</td>
            <td>{receiving?<input aria-label={'Recebido '+l.box+' '+l.id} type="number" min={l.received} max={l.qty}
              disabled={busy} value={edits[i]??l.received} onChange={e=>setEdits({...edits,[i]:e.target.value})}/>:l.received}</td></tr>;
        })}</tbody>
      </table></div>
      {error&&<p role="alert">{error}</p>}
      {manage&&<div className="lg-row lg-actions">
        {(transitions[s.status]??[]).map(next=><button key={next} disabled={busy} onClick={()=>ask(next)}>{label(next)}</button>)}
        {(editable||(receiving&&s.status!=='transit'))&&<button className="secondary" disabled={busy}
          onClick={()=>ask(s.status)}>{label(s.status)}</button>}
        {editable&&<button className="danger" disabled={busy} onClick={()=>ask('cancelled')}>Cancelar remessa</button>}
      </div>}
    </Surface>
    <Surface title="Histórico da remessa"><ol className="lg-history">
      {s.history.map((h,i)=><li key={i}><time dateTime={h.at}>{when(h.at)}</time>
        <strong>{statusNames[h.status]??h.status}</strong><span>Operador {h.actor}</span></li>)}
    </ol></Surface>
    <Dialog open={!!target&&manage} title={label(target)} onClose={()=>{if(!busy)setTarget('');}}>
      <p><strong>{name(s)}</strong> · {units(s)} un. em {s.boxes.length} caixa(s)</p>
      <p>{target===s.status?'Confirme os dados informados.':consequences[target]||'Confirme a mudança para '+statusNames[target]+'.'}</p>
      {editable&&target!=='cancelled'&&<p>{schedule.reference} · {schedule.center} · {schedule.appointment.replace('T',' ')}</p>}
      {receiving&&<p>Acumulado informado: {s.lines.reduce((n,l,i)=>n+Number(edits[i]??l.received),0)} un.</p>}
      <div className="lg-row"><button className="secondary" disabled={busy} onClick={()=>setTarget('')}>Voltar</button>
        <button className={target==='cancelled'?'danger':''} disabled={busy} onClick={confirm}>Confirmar</button></div>
    </Dialog>
  </>;
}

function Scanner({shipment:s,items,busy,manage,act}:Selected){
  const [box,setBox]=useState(s.boxes[0]?.code??'');
  const [operator,setOperator]=useState('');
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const reader=useRef<HTMLInputElement>(null);
  const retry=useRef<{id:string;item:string;box:string;token:string}|null>(null);
  const audio=useRef<AudioContext|null>(null);
  const lines=s.lines.filter(l=>l.box===box);
  const done=lines.reduce((n,l)=>n+l.checked,0),total=lines.reduce((n,l)=>n+l.qty,0);
  const allowed=manage&&canScan(s.status);
  useEffect(()=>{
    const auth=supabase?.auth?.onAuthStateChange((_,session)=>setOperator(session?.user.id??''));
    return ()=>{auth?.data.subscription.unsubscribe();void audio.current?.close();};
  },[]);
  function beep(ok:boolean){
    if(!audio.current||audio.current.state==='closed')return;
    const ctx=audio.current,osc=ctx.createOscillator(),gain=ctx.createGain();
    osc.frequency.value=ok?880:200;
    gain.gain.value=.08;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime+(ok ? .09 : .2));
  }
  async function read(){
    if(!allowed||!reader.current)return;
    if(busy){setError('Aguarde a confirmação e leia o próximo código novamente.');beep(false);return;}
    const code=reader.current.value;
    reader.current.value='';
    reader.current.focus();
    setError('');setMessage('');
    if(window.AudioContext&&!audio.current){
      try{audio.current=new AudioContext();}catch{/* A confirmação visual continua disponível. */}
    }
    let item:Item;
    try{item=scanItem(code,box,s,items);}
    catch(e){setError((e as Error).message);beep(false);return;}
    const previous=retry.current;
    if(previous&&(previous.box!==box||previous.item!==item.id)){
      setError('Confirme a última leitura antes de trocar de produto.');beep(false);return;
    }
    const payload=previous??{id:s.id,item:item.id,box,token:crypto.randomUUID()};
    retry.current=payload;
    const ok=await act('scan',payload);
    if(ok){
      retry.current=null;
      setMessage('Conferido · '+itemName(item)+' · '+box);
    }else setError('Leitura sem confirmação. Repita o código de '+itemName(item)+' na caixa '+box+'.');
    beep(ok);
    reader.current?.focus();
  }
  return <Surface title="Conferência por caixa" description={name(s)+' · '+stage(s)}
    actions={<strong>{checked(s)} / {units(s)} un. conferidas</strong>}>
    {allowed?<form className="lg-row" onSubmit={e=>{e.preventDefault();void read();}}>
      <label>Caixa<select disabled={busy} value={box} onChange={e=>{
        setBox(e.target.value);setMessage('');setError('');reader.current?.focus();
      }}>{s.boxes.map(b=><option key={b.code}>{b.code}</option>)}</select></label>
      <label className="lg-grow">SKU, código de barras ou inventário
        <input ref={reader} autoFocus autoComplete="off" readOnly={busy} placeholder="Leia o código e pressione Enter"
          onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(!e.repeat)void read();}}}/></label>
      <button disabled={busy}>{busy?'Registrando…':'Conferir unidade'}</button>
    </form>:<div className="lg-row"><label>Caixa<select value={box} onChange={e=>setBox(e.target.value)}>
      {s.boxes.map(b=><option key={b.code}>{b.code}</option>)}</select></label>
      <span>{manage?'Leitura disponível na preparação, espera e agendamento.':'Consulta sem permissão de leitura pelo scanner.'}</span></div>}
    <div className="lg-progress"><span>Caixa {box} · {done} de {total} un.</span><span>Operador · {operator||'Sessão atual'}</span></div>
    <progress aria-label="Progresso da caixa" max={total||1} value={done}/>
    {error&&<p role="alert">{error}</p>}
    <p className="lg-success" role="status">{message||(!busy&&done===total?'Caixa conferida.':'')}</p>
    <div className="table-scroll"><table><thead><tr><th>Produto</th><th>Conferido</th><th>Falta</th></tr></thead>
      <tbody>{lines.map(l=>{
        const item=items.find(i=>i.id===l.id);
        return <tr key={l.id}><td>{item?itemName(item):l.id}</td><td>{l.checked} / {l.qty}</td><td>{l.qty-l.checked}</td></tr>;
      })}</tbody>
    </table></div>
  </Surface>;
}

function Workspace({section,org,account,items,shipments,manage,refresh,go}:Props){
  const storageKey='full.selected/'+org+'/'+account;
  const [selected,setSelected]=useState(()=>{try{return sessionStorage.getItem(storageKey);}catch{return null;}});
  const [saved,setSaved]=useState<Shipment|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const lock=useRef(false);
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  const current=shipments.find(s=>s.id===saved?.id);
  // As leituras não entram no histórico. Use também a contagem para reconhecer uma atualização atrasada.
  const useSaved=saved&&(!current||saved.history.length>current.history.length||checked(saved)>checked(current));
  const list=useSaved?[saved,...shipments.filter(s=>s.id!==saved.id)]:shipments;
  const shipment=list.find(s=>s.id===selected)??list[0];
  const selectedId=shipment?.id;
  useEffect(()=>{
    if(selectedId&&!selected)setSelected(selectedId);
  },[selectedId,selected]);
  function select(id:string){
    setSelected(id);setError('');
    try{sessionStorage.setItem(storageKey,id);}catch{/* Mantém a seleção em memória. */}
  }
  const act:Action=async(command,payload)=>{
    if(lock.current||!manage)return false;
    if(!supabase){setError('Conexão com o sistema indisponível.');return false;}
    lock.current=true;setBusy(true);setError('');
    try{
      const {data,error}=await supabase.rpc('full_shipment_action',{org_id:org,account_id:account,command,payload});
      if(!alive.current)return false;
      if(error){
        setError(error.code==='23505'?'Referência ML já utilizada nesta conta.':
          error.code==='42501'?'Verifique a permissão de transferência e a conexão da conta.':
          error.code==='23514'?'Confira o status da remessa, as quantidades, os vínculos e o estoque de origem.':
          'Não foi possível registrar a operação. Atualize os dados antes de tentar novamente.');
        return false;
      }
      if(data?.id!==payload.id||!Array.isArray(data.lines)||!Array.isArray(data.history)||!Array.isArray(data.boxes))
        throw Error();
      setSaved(data);
      select(data.id);
    }catch{
      if(alive.current)setError('Operação sem confirmação. Confira a remessa antes de repetir.');
      return false;
    }finally{lock.current=false;if(alive.current)setBusy(false);}
    if(command==='create')go('shipments');
    refresh();
    return true;
  };
  return <div className="full-logistics">
    <p className="lg-notice">Crie e agende o envio somente no painel oficial do Mercado Livre. Aqui você registra a remessa e movimenta o estoque local.</p>
    {error&&<p role="alert">{error}</p>}
    {section==='new'?(manage?<NewShipment items={items} act={act} busy={busy}/>:
      <p>É preciso ter permissão de transferência para criar remessas.</p>):<>
      <div className="lg-row">
        {shipment&&<label className="lg-grow">Remessa<select value={shipment.id} disabled={busy} onChange={e=>select(e.target.value)}>
          {list.map(s=><option key={s.id} value={s.id}>{name(s)} · {stage(s)} · {units(s)} un. · {when(s.created)}</option>)}
        </select></label>}
        {shipment&&section!=='shipments'&&<button disabled={busy} className="secondary" onClick={()=>{select(shipment.id);go('shipments');}}>Ver remessa</button>}
        {shipment&&section!=='check'&&<button disabled={busy} className="secondary" onClick={()=>{select(shipment.id);go('check');}}>Conferir caixas</button>}
        {shipment&&section!=='print'&&<button disabled={busy} className="secondary" onClick={()=>{select(shipment.id);go('print');}}>Imprimir</button>}
        {manage&&<button disabled={busy} onClick={()=>go('new')}>Novo envio</button>}
      </div>
      {!shipment?<p>Nenhuma remessa nesta conta.</p>:section==='print'?<FullPrint shipment={shipment} items={items}/>:
        section==='check'?<Scanner key={shipment.id} shipment={shipment} {...{items,manage,busy,act}}/>:
          <ShipmentDetails key={JSON.stringify([shipment.id,shipment.status,shipment.history.length])}
            shipment={shipment} {...{items,manage,busy,act}}/>}
    </>}
  </div>;
}

export default function Logistics(props:Props){
  return <Workspace key={props.org+'/'+props.account} {...props}/>;
}
