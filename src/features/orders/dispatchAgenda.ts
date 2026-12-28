export type Order={id:string;external_order_id:string;marketplace_account_id?:string;pack_id?:string|null;shipment_id?:string|null;queue_cursor?:string;channel:string;status:string;created_at?:string;customer_name?:string|null;currency?:string;total_minor?:number;source?:string;
  dispatch_at?:string|null;label_available_at?:string|null;shipment_status?:string|null;shipment_substatus?:string|null;
  logistic_type?:string|null;agenda_checked_at?:string|null;sla_checked_at?:string|null;remote_order_status?:string|null};
export type AgendaResult={orders:string[];shipmentId?:string|null;dispatchAt:string|null;labelAt:string|null;shipmentStatus:string|null;
  shipmentSubstatus:string|null;logisticType?:string|null;orderStatus?:string|null;error?:string};
const dispatched=(status:string|null,substatus:string|null)=>
  ['shipped','delivered','returned','not_delivered'].includes(status??'')||
  ['in_hub','picked_up','dropped_off'].includes(substatus??'');
export const labelStateNames={cancelled:'Cancelada · Não enviar',ready:'Pronta para imprimir',buffered:'Aguardando liberação',invoice_pending:'NF-e para gerenciar',
  printed:'Impressa',packing:'Em separação',sent:'Enviada',other:'Outro estado',unknown:'A verificar'} as const;
export type LabelState=keyof typeof labelStateNames;
export function labelState(result?:AgendaResult):LabelState{
  if(isCancelled(result))return 'cancelled';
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
  if(!row.agenda_checked_at&&row.status!=='cancelled')return undefined;
  return {orders:[row.external_order_id],shipmentId:row.shipment_id,dispatchAt:row.dispatch_at??null,labelAt:row.label_available_at??null,
    shipmentStatus:row.shipment_status??null,shipmentSubstatus:row.shipment_substatus??null,
    logisticType:row.logistic_type??null,orderStatus:row.status==='cancelled'?'cancelled':row.remote_order_status??null};
}
export function dispatchWindow(today:string){
  return Array.from({length:8},(_,index)=>addDay(today,index-1));
}

function pendingShipment(status?:string|null,substatus?:string|null,logistics?:string|null){
  return logistics!=='fulfillment'&&substatus!=='in_warehouse'&&status!=='cancelled'&&
    !dispatched(status??null,substatus??null);
}

// An unclassified recent sale needs an SLA lookup, never a guessed shipping date.
export function needsDispatchCheck(row:Order,days:string[]){
  if(row.status!=='paid'||row.remote_order_status==='cancelled'||
    !pendingShipment(row.shipment_status,row.shipment_substatus,row.logistic_type))return false;
  const date=row.dispatch_at??row.created_at;
  return !date||Number.isFinite(Date.parse(date))&&days.includes(localDay(date));
}

export function pendingDay(result:AgendaResult|undefined,days:string[]){
  if(!result?.dispatchAt||result.error||isCancelled(result)||
    !pendingShipment(result.shipmentStatus,result.shipmentSubstatus,result.logisticType)||
    !Number.isFinite(Date.parse(result.dispatchAt)))return null;
  const day=localDay(result.dispatchAt);
  return days.includes(day)?day:null;
}

export function agendaRefreshQueue(rows:Order[],now:Date,force=false){
  const days=dispatchWindow(localDay(now)),time=now.getTime();
  return rows.filter(row=>{
    if(!needsDispatchCheck(row,days))return false;
    const checked=row.agenda_checked_at?Date.parse(row.agenda_checked_at):NaN;
    return force||!Number.isFinite(checked)||!row.logistic_type||time-checked>=5*60_000;
  }).sort((left,right)=>(left.dispatch_at??'9999').localeCompare(right.dispatch_at??'9999')||
    (right.created_at??'').localeCompare(left.created_at??''));
}
export function agendaBucket(agenda:AgendaResult|undefined,today:string){
  if(!agenda)return 'checking';
  if(agenda.logisticType==='fulfillment'||agenda.shipmentSubstatus==='in_warehouse')return 'excluded';
  if(isCancelled(agenda)&&!agenda.dispatchAt)return 'cancelled';
  if(agenda.error)return 'unknown';
  if(dispatched(agenda.shipmentStatus,agenda.shipmentSubstatus))return 'completed';
  if(!agenda.dispatchAt)return 'unknown';
  const day=localDay(agenda.dispatchAt);
  return day<today?(isCancelled(agenda)?'cancelled':'overdue'):day>addDay(today,6)?'later':day;}

export function isCancelled(result?:AgendaResult){
  return result?.shipmentStatus==='cancelled'||result?.orderStatus==='cancelled';
}
export function saleKey(row:Order,result?:AgendaResult){
  const shipment=result?.shipmentId??row.shipment_id;
  return `${row.marketplace_account_id}:${shipment?'shipment:'+shipment:row.pack_id?'pack:'+row.pack_id:'order:'+row.external_order_id}`;
}
export function dispatchGroups(orders:Order[],agenda:Record<string,AgendaResult>,today:string){
  const byDay=new Map<string,Order[]>();
  const totals=new Map<string,Set<string>>();
  const days=dispatchWindow(today);
  let failedDeadlines=0;
  for(const row of orders){
    if(row.status!=='paid')continue;
    const result=agenda[row.id];
    if(result?.error)failedDeadlines++;
    const bucket=pendingDay(result,days);
    if(!bucket)continue;
    const groups=[bucket,'all'];
    for(const key of groups){
      if(!byDay.has(key)){byDay.set(key,[]);totals.set(key,new Set());}
      byDay.get(key)!.push(row);
      totals.get(key)!.add(saleKey(row,result));
    }
  }
  return {byDay,totals,failedDeadlines};
}

export function searchSales(rows:Order[],agenda:Record<string,AgendaResult>,query:string,filter:LabelState|''){
  const term=query.trim().replace(/^#/,'').toLocaleLowerCase('pt-BR');
  if(!term&&!filter)return rows.slice();
  const found=new Set<string>();
  for(const row of rows){
    const result=agenda[row.id];
    if(filter&&labelState(result)!==filter)continue;
    if(!term||[row.external_order_id,row.pack_id,row.shipment_id,result?.shipmentId,row.customer_name]
      .some(value=>value?.toLocaleLowerCase('pt-BR').includes(term)))found.add(saleKey(row,result));
  }
  return rows.filter(row=>found.has(saleKey(row,agenda[row.id])));
}

export function dispatchSummary(rows:Order[],agenda:Record<string,AgendaResult>,today:string){
  const states=new Map<string,string>();
  for(const row of rows){
    const result=agenda[row.id];
    const key=saleKey(row,result);
    const state=isCancelled(result)?'Canceladas · Não enviar':
      agendaBucket(result,today)==='overdue'?'Atrasadas':
      labelState(result)==='invoice_pending'?'NF-e para gerenciar':
      labelState(result)==='printed'?'Prontas para enviar':
      labelState(result)==='ready'?'Etiquetas para imprimir':labelStateNames[labelState(result)];
    if(!states.has(key)||isCancelled(result))states.set(key,state);
  }
  const counts=new Map<string,number>();
  for(const state of states.values())counts.set(state,(counts.get(state)??0)+1);
  return [...counts].map(([state,count])=>state+' ('+count+')').join(' · ');
}
