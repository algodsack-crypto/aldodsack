import { useState, type FormEvent } from 'react';
import { supabase } from '../../lib/supabase';
import OrderTimeline from './OrderTimeline';
import ReturnsPanel from './ReturnsPanel';

export type OrderItem={order_id?:string;variation_id:string;warehouse_id:string;sku?:string;sku_snapshot?:string;title?:string;
  quantity:number;unit_price_minor?:number;total_minor?:number;cost_snapshot_minor?:number|null;currency?:string};
export type OrderDetailsData={
  order:{currency:string;subtotal_minor:number;discount_minor:number;fee_minor:number;freight_minor:number;tax_minor:number;total_minor:number};
  customer?:{name:string;email?:string}|null; items:OrderItem[];
  payments:Array<{id:string;status:string;amount_minor:number;refunded_minor:number;currency:string;occurred_at:string}>;
  shipments:Array<{id:string;status:string;carrier?:string;tracking_code?:string;occurred_at:string}>;
  returns:Array<{id:string;status:string;external_return_id:string;occurred_at:string}>;
  refunds:Array<{id:string;amount_minor:number;currency:string;occurred_at:string}>;
  notes:Array<{id:string;body:string;created_at:string}>;
  events:Array<{id:string;kind:string;status:string;occurred_at:string}>;
};
export function formatMoney(minor:number,currency:string){return new Intl.NumberFormat('pt-BR',{style:'currency',currency}).format(minor/100);}
export function displayMoney(minor:number,currency:string){return formatMoney(minor,currency).replace('\u00a0',' ');}

export default function OrderDetails({orderId,externalId,organizationId,initialDetails,items}:{
  orderId:string;externalId:string;organizationId?:string;initialDetails?:OrderDetailsData;items?:OrderItem[]}){
  const legacy=items?.filter(item=>item.order_id===orderId);
  const [details,setDetails]=useState<OrderDetailsData|undefined>(initialDetails);
  const [loaded,setLoaded]=useState(Boolean(initialDetails)); const [message,setMessage]=useState(''); const [note,setNote]=useState('');
  async function load(force=false){
    if((loaded&&!force)||!organizationId||!supabase)return;
    const {data,error}=await supabase.rpc('get_order_details',{org_id:organizationId,ordered:orderId});
    if(error)setMessage('Não foi possível carregar os detalhes.'); else {setLoaded(true);setMessage('');setDetails(data as OrderDetailsData);}
  }
  async function saveNote(event:FormEvent){event.preventDefault(); if(!supabase||!organizationId||!note.trim())return;
    const {error}=await supabase.rpc('add_order_note',{org_id:organizationId,ordered:orderId,note:note.trim()});
    if(error)setMessage('Não foi possível salvar a nota.'); else {setNote('');await load(true);}}
  if(legacy)return <details><summary aria-label={`Ver itens de ${externalId}`}>Ver itens</summary>
    {legacy.length?<ul>{legacy.map(item=><li key={`${item.variation_id}:${item.warehouse_id}`}>
      {item.sku??item.variation_id} — {item.quantity} unidade(s) — depósito {item.warehouse_id}</li>)}</ul>:<p>Itens ainda não disponíveis.</p>}</details>;
  return <details open={Boolean(initialDetails)} onToggle={event=>{if(event.currentTarget.open)void load();}}>
    <summary aria-label={`Ver detalhes de ${externalId}`}>Ver detalhes</summary>{message&&<p role="status">{message}</p>}
    {details&&<div><h3>Cliente</h3><p><span>{details.customer?.name??'Cliente não informado'}</span>{details.customer?.email&&` — ${details.customer.email}`}</p>
      <h3>Totais comerciais</h3><dl><dt>Subtotal</dt><dd>{displayMoney(details.order.subtotal_minor,details.order.currency)}</dd>
      <dt>Descontos</dt><dd>{displayMoney(details.order.discount_minor,details.order.currency)}</dd><dt>Taxas</dt><dd>{displayMoney(details.order.fee_minor,details.order.currency)}</dd>
      <dt>Frete</dt><dd>{displayMoney(details.order.freight_minor,details.order.currency)}</dd><dt>Impostos</dt><dd>{displayMoney(details.order.tax_minor,details.order.currency)}</dd>
      <dt>Total</dt><dd>{displayMoney(details.order.total_minor,details.order.currency)}</dd></dl>
      <h3>Itens</h3><ul>{details.items.map(item=><li key={`${item.variation_id}:${item.warehouse_id}`}>
        {item.sku??item.sku_snapshot??item.variation_id} — {item.quantity} unidade(s) — {displayMoney(item.total_minor??0,item.currency??details.order.currency)}</li>)}</ul>
      <OrderTimeline {...details}/><ReturnsPanel returns={details.returns}/><h3>Notas</h3>
      <ul>{details.notes.map(row=><li key={row.id}>{row.body}</li>)}</ul>
      {organizationId&&<form onSubmit={saveNote}><label>Nova nota<textarea value={note} maxLength={2000} onChange={e=>setNote(e.target.value)}/></label>
        <button disabled={!note.trim()}>Salvar nota</button></form>}</div>}
  </details>;
}
