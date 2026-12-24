export type Order={id:string;external_order_id:string;marketplace_account_id?:string;pack_id?:string|null;channel:string;status:string;created_at?:string;customer_name?:string|null;currency?:string;total_minor?:number;source?:string;
  dispatch_at?:string|null;label_available_at?:string|null;shipment_status?:string|null;shipment_substatus?:string|null;
  logistic_type?:string|null;agenda_checked_at?:string|null;sla_checked_at?:string|null;remote_order_status?:string|null};
export type AgendaResult={orders:string[];dispatchAt:string|null;labelAt:string|null;shipmentStatus:string|null;
  shipmentSubstatus:string|null;logisticType?:string|null;orderStatus?:string|null;error?:string};
const dispatched=(status:string|null,substatus:string|null)=>
  ['shipped','delivered','returned','not_delivered'].includes(status??'')||
  ['in_hub','picked_up','dropped_off'].includes(substatus??'');
export const labelStateNames={ready:'Pronta para imprimir',buffered:'Aguardando liberação',invoice_pending:'Aguardando NF-e',
  printed:'Impressa',packing:'Em separação',sent:'Enviada',other:'Outro estado',unknown:'A verificar'} as const;
export type LabelState=keyof typeof labelStateNames;
export function labelState(result?:AgendaResult):LabelState{
  if(!result||result.error)return 'unknown';
  if(dispatched(result.shipmentStatus,result.shipmentSubstatus))return 'sent';
  if(!result.shipmentStatus)return 'unknown';
  if(result.shipmentSubstatus==='ready_to_print')return 'ready';
  if(result.shipmentSubstatus==='buffered')return 'buffered';
  if(result.shipmentSubstatus==='invoice_pending')return 'invoice_pending';
  if(result.shipmentSubstatus==='printed')return 'printed';
  if(result.shipmentSubstatus==='in_packing_list')return 'packing';
  return 'other';
}
export const zone='America/Sao_Paulo';
const dayFormat = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
export function localDay(value:Date|string){const parts=dayFormat.formatToParts(value instanceof Date?value:new Date(value));
  const part=(kind:string)=>parts.find(item=>item.type===kind)?.value??'';
  return `${part('year')}-${part('month')}-${part('day')}`;}
export function addDay(day:string,offset:number){const [year,month,date]=day.split('-').map(Number);
  return new Date(Date.UTC(year,month-1,date+offset)).toISOString().slice(0,10);}
export function cachedAgenda(row:Order):AgendaResult|undefined{
  if(!row.agenda_checked_at)return undefined;
  return {orders:[row.external_order_id],dispatchAt:row.dispatch_at??null,labelAt:row.label_available_at??null,
    shipmentStatus:row.shipment_status??null,shipmentSubstatus:row.shipment_substatus??null,
    logisticType:row.logistic_type??null,orderStatus:row.remote_order_status??null};
}
export function agendaRefreshQueue(rows:Order[],now:Date){
  const today=localDay(now),lastDay=addDay(today,6),time=now.getTime();
  const priority=(row:Order)=>{
    if(row.remote_order_status==='cancelled'||row.shipment_status==='cancelled'||
      dispatched(row.shipment_status??null,row.shipment_substatus??null))return 3;
    if(!row.dispatch_at)return 1;
    return localDay(row.dispatch_at)<=lastDay?0:2;
  };
  return rows.filter(row=>{
    if(row.logistic_type==='fulfillment'||row.shipment_substatus==='in_warehouse')return false;
    // shortcut: posted orders no longer affect pending counts; rescan them when historical tracking is added.
    if(priority(row)===3)return false;
    const checked=row.agenda_checked_at?Date.parse(row.agenda_checked_at):NaN;
    return !Number.isFinite(checked)||!row.logistic_type||time-checked>=5*60_000;
  }).sort((left,right)=>priority(left)-priority(right)||
    (priority(left)===0||priority(left)===2?(left.dispatch_at??'').localeCompare(right.dispatch_at??''):
      (right.created_at??'').localeCompare(left.created_at??'')));
}
export function agendaBucket(agenda:AgendaResult|undefined,today:string){
  if(!agenda)return 'checking';
  if(agenda.error)return 'unknown';
  if(agenda.logisticType==='fulfillment'||agenda.shipmentSubstatus==='in_warehouse')return 'excluded';
  if(agenda.orderStatus==='cancelled'||agenda.shipmentStatus==='cancelled')return 'excluded';
  if(dispatched(agenda.shipmentStatus,agenda.shipmentSubstatus))return 'completed';
  if(!agenda.dispatchAt)return 'unknown';
  const day=localDay(agenda.dispatchAt);
  return day<today?'overdue':day>addDay(today,6)?'later':day;}
