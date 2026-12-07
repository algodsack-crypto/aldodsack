import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

type Location={type:string;store:string;node:string;quantity:number;writable:boolean};
type Mapping={warehouse:string;warehouseName:string;store:string;node:string}|null;
type State={mode:'mapped'|'auto_mapped'|'selection_required'|'no_writable_location';
  warehouse:{id:string;name:string}|null;locations:Location[];mapping:Mapping};
type Invoke=(name:string,options:{body:Record<string,string>})=>Promise<{data:State|null;error:unknown}>;
type Props={organizationId:string;accountId:string;disabled?:boolean;onMessage?:(message:string)=>void;invoke?:Invoke};

const key=(store:string,node:string)=>`${store}\u0000${node}`;

export default function MercadoLivreWarehouseControl({organizationId,accountId,disabled=false,onMessage,invoke}:Props){
  const[state,setState]=useState<State|null>(null),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),
    [error,setError]=useState(''),[message,setMessage]=useState('');
  const call:Invoke=invoke??(async(name,options)=>{
    if(!supabase)return{data:null,error:new Error('unavailable')};
    return await supabase.functions.invoke(name,options) as {data:State|null;error:unknown};
  });
  async function load(){setBusy(true);setError('');
    const result=await call('mercado-livre-warehouses',{body:{org:organizationId,account:accountId,action:'status'}});
    if(result.error||!result.data){setError('Não foi possível carregar os depósitos do Mercado Livre.');setState(null)}
    else{setState(result.data);setSelected(result.data.mapping?key(result.data.mapping.store,result.data.mapping.node):'')}
    setBusy(false);
  }
  useEffect(()=>{void load()},[organizationId,accountId]);
  async function save(){if(!state?.warehouse||!selected)return;const[store,node]=selected.split('\u0000');
    setBusy(true);setError('');setMessage('');
    const result=await call('mercado-livre-warehouses',{body:{org:organizationId,account:accountId,action:'save',
      warehouse:state.warehouse.id,store,node}});
    if(result.error||!result.data)setError('Não foi possível salvar o vínculo do depósito.');
    else{setState(result.data);setSelected(key(store,node));setMessage('Vínculo salvo. O estoque será sincronizado com o depósito Principal.');
      onMessage?.('Depósito do Mercado Livre vinculado ao estoque Principal.')}
    setBusy(false);
  }
  const writable=state?.locations.filter(location=>location.writable)??[],full=state?.locations.filter(location=>!location.writable)??[];
  return <section className="ml-warehouse-control" aria-labelledby={`ml-warehouse-${accountId}`}>
    <h3 id={`ml-warehouse-${accountId}`}>Depósito de estoque</h3>
    {busy&&!state&&<p role="status">Carregando depósitos…</p>}
    {error&&<><p role="alert">{error}</p><button type="button" className="secondary" disabled={busy} onClick={()=>void load()}>
      Tentar novamente
    </button></>}
    {state&&<>
      <p>Depósito do ERP: <strong>{state.warehouse?.name??'Principal não encontrado'}</strong></p>
      {state.mapping&&<p>Vínculo atual: {state.mapping.store} · {state.mapping.node}</p>}
      {state.mode==='auto_mapped'&&<p role="status">Único depósito comum vinculado automaticamente.</p>}
      {state.mode==='no_writable_location'&&<p>Nenhum depósito comum editável foi encontrado. Estoques Full permanecem separados.</p>}
      {writable.length>0&&<div className="ml-warehouse-actions">
        <label>Depósito do Mercado Livre<select value={selected} disabled={disabled||busy}
          onChange={event=>setSelected(event.target.value)}>
          <option value="">Selecione o depósito</option>
          {writable.map(location=><option key={key(location.store,location.node)} value={key(location.store,location.node)}>
            {location.store} · {location.node} — {location.quantity} un.
          </option>)}
        </select></label>
        {(writable.length>1||state.mode==='selection_required')&&<button type="button" disabled={disabled||busy||!selected}
          onClick={()=>void save()}>Salvar vínculo</button>}
      </div>}
      {full.length>0&&<div className="ml-full-locations"><strong>Full · Somente leitura</strong>
        <ul>{full.map(location=><li key={key(location.store,location.node)}>{location.store} · {location.node} — {location.quantity} un.</li>)}</ul>
      </div>}
      {message&&<p role="status">{message}</p>}
    </>}
  </section>;
}
