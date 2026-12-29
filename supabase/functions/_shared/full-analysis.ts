import type { Data, Item } from './full-types.ts';

const ms=86400000;
const brasilia=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'});
export const day=(now:string,ago=0)=>brasilia.format(Date.parse(now)-ago*ms);
export function leadDays(data:Data){
  const times=data.shipments.flatMap(s=>{
    const transit=s.history.find(e=>e.status==='transit');
    const received=s.history.find(e=>e.status==='received');
    return transit&&received?[Math.max(0,Date.parse(received.at)-Date.parse(transit.at))]:[];
  });
  return times.length?Math.ceil(times.reduce((n,t)=>n+t,0)/times.length/ms):data.settings.lead;
}

export function analyze(data:Data):Item[]{
  const {period,days,safety}=data.settings;
  const today=day(data.now),cutoff=day(data.now,period-1);
  const lead=leadDays(data);
  const span=Math.max(1,Math.min(period,data.since?1+(Date.parse(today)-Date.parse(data.since))/ms:period));
  const lastWeek=day(data.now,6),priorWeek=day(data.now,13);
  const group=new Map(data.items.map(i=>[i.id,i.inventory||i.id]));
  const movement=new Map<string,{planned:number;transit:number}>();
  for(const s of data.shipments){
    if(['finished','cancelled'].includes(s.status))continue;
    for(const line of s.lines){
      const key=group.get(line.id)??line.id;
      const q=movement.get(key)??{planned:0,transit:0};
      if(['transit','received','checking','discrepancy'].includes(s.status))q.transit+=line.qty-line.received;
      else q.planned+=line.qty;
      movement.set(key,q);
    }
  }
  const sales=new Map<string,{units:number;recent:number;previous:number}>();
  for(const line of data.sales){
    if(!line.full)continue;
    const key=group.get(line.id)??line.id;
    const q=sales.get(key)??{units:0,recent:0,previous:0};
    if(line.day>=cutoff)q.units+=line.qty;
    if(line.day>=lastWeek)q.recent+=line.qty;
    else if(line.day>=priorWeek)q.previous+=line.qty;
    sales.set(key,q);
  }
  const used=new Set<string>();
  const rows=data.items.map(item=>{
    const key=group.get(item.id)!;
    const {planned,transit}=movement.get(key)??{planned:0,transit:0};
    const {units,recent,previous}=sales.get(key)??{units:0,recent:0,previous:0};
    const weeks=item.history.filter(h=>h.start>=cutoff&&h.end<=today);
    const weeklyUnits=weeks.reduce((n,w)=>n+w.sold,0);
    const out=weeks.reduce((n,w)=>n+w.out,0);
    const weekDays=weeks.reduce((n,w)=>n+1+(Date.parse(w.end)-Date.parse(w.start))/ms,0);
    const useWeekly=weekDays>out&&(weekDays>span||weeklyUnits>units);
    const count=useWeekly?weeklyUnits:units;
    const active=Math.max(1,(useWeekly?weekDays:span)-out);
    const trend=previous&&span>=14?(recent-previous)/previous:null;
    const daily=count?count/active:null;
    const coverage=daily&&item.available!=null?item.available/daily:null;
    const factor=1+Math.max(-.2,Math.min(.2,(trend??0)/2));
    const target=daily==null?null:Math.ceil(daily*factor*(days+lead+safety));
    const need=target==null||item.available==null?null:Math.max(0,target-item.available-transit-planned);
    const blocked=item.restricted||Boolean(item.details.noFiscalCoverage||item.details.no_fiscal_coverage);
    const send=need==null||item.local==null||!item.inventory||blocked?null:Math.min(need,item.local);
    const risk=item.available===null?'unknown':item.available===0||coverage!=null&&coverage<=Math.max(3,lead)?'critical':
      coverage==null?'unknown':coverage>2*(days+lead+safety)?'excess':coverage<=lead+safety+7?'low':
      need?'watch':'ok';
    const reason=(daily==null?'Sem vendas suficientes para prever consumo.':
      count+' un. em '+active+' dias com estoque'+(useWeekly?' (semanas do ML)':'')+' · '+out+' dias de ruptura informados · '+
      'meta de '+target+' un. para '+days+' dias + '+lead+' de recebimento + '+safety+' de segurança · tendência '+Math.round((factor-1)*100)+'% · '+
      (item.available??'—')+' disponíveis, '+transit+' em trânsito, '+planned+' planejadas.')+
      (blocked?' Restrição fiscal ou logística.':item.local==null?' Confira o vínculo local.':'');
    return {...item,planned,transit,trend,daily,coverage,need,send,risk,reason};
  });
  const allocated=new Map<string,number>();
  return rows.sort((a,b)=>(a.coverage??Infinity)-(b.coverage??Infinity)||(b.local??-1)-(a.local??-1)||a.id.localeCompare(b.id)).map(r=>{
    if(!r.inventory||r.send==null)return r;
    if(used.has(r.inventory))return {...r,send:0,reason:r.reason+' Estoque compartilhado já considerado.'};
    const sku=r.mapped||r.id;
    const spent=allocated.get(sku)??0;
    const send=Math.min(r.send,Math.max(0,(r.local??0)-spent));
    if(send>0)used.add(r.inventory);
    allocated.set(sku,spent+send);
    return {...r,send};
  });
}

export function finances(data:Data,days:number){
  const first=day(data.now,days-1),today=day(data.now);
  const items=new Map(data.items.map(i=>[i.id,i]));
  const amounts=new Map<string,{id:string;full:boolean;gross:number;missing:boolean;units:number;fees:number|null;extra:number}>();
  function get(id:string,full:boolean){
    const key=String(full)+id;
    const value=amounts.get(key)??{id,full,gross:0,missing:false,units:0,fees:0,extra:0};
    amounts.set(key,value);return value;
  }
  for(const s of data.sales){
    if(s.day<first||s.day>today)continue;
    const r=get(s.id,s.full);
    r.units+=s.qty;
    if(s.gross==null)r.missing=true;else r.gross+=s.gross;
    r.fees=r.fees==null||s.fee==null?null:r.fees+s.fee;
  }
  for(const t of data.tickets){
    if(t.kind==='cost'&&t.state!=='cancelled'&&t.due>=first&&t.due<=today&&t.value!=null)get(t.item,true).extra+=t.value;
  }
  return [...amounts.values()].map(r=>{
    const unit=items.get(r.id)?.cost;
    const cost=unit==null&&r.units?null:(unit??0)*r.units;
    const profit=r.missing||cost==null||r.fees==null?null:r.gross-cost-r.fees-r.extra;
    return {...r,cost,profit,margin:profit==null||!r.gross?null:100*profit/r.gross};
  });
}
