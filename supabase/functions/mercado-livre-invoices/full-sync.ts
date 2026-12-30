import { analyze,day } from '../_shared/full-analysis.ts';
import type { Data } from '../_shared/full-types.ts';
import type { Database } from '../_shared/integrations/ml-server.ts';
import { collectFull } from './full-api.ts';
import { collectSales,dayOf,type Cursor } from './full-orders.ts';
import { shipmentSchedule } from './agenda.ts';

type State=Cursor & {opsUntil?:number;opsFailures?:number;offset?:number;lastOps?:string;opsByCode?:Record<string,string>;lastListing?:string;lastInventory?:string;reportDay?:string};
export async function syncFull(db:Database,org:string,account:string,cycle:string,seller:string,
  api:(path:string)=>Promise<Response>,state:State) {
  const now=Date.now(),today=dayOf(now),yesterday=dayOf(now-86400000);
  let stopped=false,opsUntil=0;
  // Multi-inventory operation reports can be throttled even after a successful
  // single-code retry. Rotate one report per cycle, independently of stock volume.
  const operationCount=(state.opsUntil??0)>now?0:1;
  async function get(path:string){
    if(stopped||Date.now()-now>95000)throw Error('limit');
    const res=await api(path);
    // A quota on the movement report must not freeze independent order and inventory cursors.
    if(res.status===429&&path.startsWith('/stock/fulfillment/operations/')){
      const retry=res.headers.get('Retry-After')??'';
      const until=/^\d+$/.test(retry)?now+Number(retry)*1000:Date.parse(retry);
      opsUntil=Math.max(Number.isFinite(until)?until:0,now+Math.min(3600000,270000*2**Math.min(4,state.opsFailures??0)));
    }else if(res.status===429||res.status===401)stopped=true;
    return res;
  }
  const listings=await db`select l.external_listing_id id from public.listings l
    where (l.organization_id,l.channel,l.account_id)=(${org},'ML',${account})
    order by l.external_listing_id<=${state.lastListing??''},l.external_listing_id limit 60`;
  // Rotate all stock codes even when the movement report is throttled. Sort only
  // inside the selected page for the report, never move the stock cursor with it.
  const inventory=await db`select i.inventory from (
    select inventory from ml_private.full_stock where org=${org} and account=${account}
    union select inventory from ml_private.full_items where org=${org} and account=${account} and inventory is not null
    ) i order by i.inventory<=${state.lastInventory??''},i.inventory limit 16`;
  const prior=state.opsByCode??{};
  const codes:string[]=inventory.map(r=>r.inventory);
  if(operationCount)codes.sort((a,b)=>String(prior[a]??'').localeCompare(String(prior[b]??'')));
  const start=dayOf(now-7*86400000);
  const since=codes.length<operationCount?start:codes.slice(0,operationCount).reduce((date,code)=>{
    const last=prior[code]?.slice(0,10);
    return !last||last<dayOf(now-50*86400000)?(date<start?date:start):last<date?last:date;
  },yesterday);
  const collected=await collectFull({seller,get,listings:listings.map(r=>r.id),
    inventories:codes,discover:true,operationCount,offset:state.offset??0,
    since,today,scroll:null});
  const sales=stopped?{orders:[],next:state,errors:[]}:await collectSales(seller,get,state,now);
  const errors=new Set([...collected.errors,...sales.errors]);
  const next:State={...sales.next,offset:collected.offset};
  // Advance even past an inaccessible identifier. Otherwise a permanent 404 can starve later items.
  if(!stopped){
    next.lastListing=listings.at(-1)?.id??'';
    next.lastInventory=inventory.at(-1)?.inventory??'';
  }
  if(opsUntil){
    next.opsFailures=(state.opsFailures??0)+1;
    next.opsUntil=opsUntil;
  }
  if(operationCount&&collected.stocks.length&&!stopped&&!collected.errors.some(e=>e.startsWith('operations:'))){
    delete next.opsFailures;
    delete next.opsUntil;
    next.lastOps=today;
    next.opsByCode={...prior};
    for(const row of collected.stocks.slice(0,operationCount))next.opsByCode[row.inventory]=today+'-'+now;
  }
  const {items,plans,stocks,operations}=collected;
  const unique=<T>(rows:T[],key:(row:T)=>string)=>Array.from(new Map(rows.map(row=>[key(row),row])).values());
  // Persist one validated batch, never zero out a SKU after a failed read.
  await db.begin(async sql=>{
    const [active]=await sql`select 1 from ml_private.full_control where cycle=${cycle} and not paused for update`;
    if(!active)throw Error('stale');
    await sql`insert into ml_private.full_items(org,account,mlb,variant,inventory,meta)
      select ${org},${account},i->>'mlb',i->>'variant',i->>'inventory',i from jsonb_array_elements(${db.json(items)}::jsonb)i
      on conflict(org,account,mlb,variant) do update set inventory=excluded.inventory,meta=excluded.meta,checked=now()`;
    await sql`insert into ml_private.full_stock(org,account,inventory,plan)
      select ${org},${account},p->>'inventory',p from jsonb_array_elements(${db.json(unique(plans,p=>p.inventory))}::jsonb)p
      on conflict(org,account,inventory) do update set plan=excluded.plan`;
    await sql`insert into ml_private.full_stock as prior(org,account,inventory,stock,observed,positive_since)
      select ${org},${account},s->>'inventory',s,now(),case when (s->>'total')::int>0 then (now() at time zone 'America/Sao_Paulo')::date end from jsonb_array_elements(${db.json(stocks)}::jsonb)s
      on conflict(org,account,inventory) do update set stock=excluded.stock,observed=now(),positive_since=case when excluded.positive_since is not null then coalesce(prior.positive_since,excluded.positive_since) end`;
    await sql`update ml_private.full_items i set restricted=coalesce((s.plan->>'restricted')::boolean,false)
      or coalesce((s.stock->'details'->>'not_supported')::int,0)>0 or coalesce((s.stock->'details'->>'noFiscalCoverage')::int,0)>0 from ml_private.full_stock s
      where (s.org,s.account,s.inventory)=(i.org,i.account,i.inventory) and i.org=${org} and i.account=${account}`;
    await sql`insert into ml_private.full_operations(org,account,id,occurred,info)
      select ${org},${account},x->>'id',(x->>'at')::timestamptz,x from jsonb_array_elements(${db.json(operations)}::jsonb)x
      on conflict do nothing`;
    await sql`insert into ml_private.full_orders as existing(org,account,id,modified,day,shipment,is_full,lines)
      select ${org},${account},s.id,s.modified,s.day,s.shipment,coalesce(s.is_full,nullif(a.logistic_type,'')='fulfillment'),s.lines
      from jsonb_to_recordset(${db.json(sales.orders)}::jsonb) s(id text,modified timestamptz,day date,shipment text,is_full boolean,lines jsonb)
      left join ml_private.fiscal_snapshot_agenda a on
        (a.org,a.account,a.external_order_id,a.shipment_id)=(${org},${account},s.id,s.shipment)
      on conflict(org,account,id) do update set modified=excluded.modified,lines=excluded.lines,shipment=excluded.shipment,
        is_full=coalesce(excluded.is_full,case when existing.shipment=excluded.shipment then existing.is_full end)
        where existing.modified<=excluded.modified`;
    await sql`update ml_private.full_orders s set is_full=true from ml_private.full_operations x
      where (s.org,s.account)=(${org},${account}) and s.is_full is null and
      (x.org,x.account,x.info->>'reference')=(s.org,s.account,s.shipment) and x.info->>'type'='SALE_CONFIRMATION'`;
    await sql`update ml_private.full_control set cursor_state=${db.json(next)} where cycle=${cycle}`;
    if(state.lastOps!==today){
      await sql`delete from ml_private.full_orders where org=${org} and account=${account} and day<current_date-92`;
      await sql`delete from ml_private.full_operations where org=${org} and account=${account} and occurred<now()-interval '365 days'`;
    }
  });
  const pending=await db`select id,shipment from ml_private.full_orders s
    where (s.org,s.account)=(${org},${account}) and s.is_full is null and s.shipment ~ '^[0-9]+$' and s.lines<>'[]'
    order by checked nulls first,day desc,id limit 20`;
  for(let i=0;i<pending.length&&!stopped;i+=4){
    await Promise.all(pending.slice(i,i+4).map(async row=>{
      let full:boolean|null=null;
      try{
        const reply=await get('/shipments/'+row.shipment);
        if(!reply.ok)errors.add('shipments:'+reply.status);
        else {
          const schedule=shipmentSchedule(await reply.json(),row.shipment,seller);
          if(!schedule.logisticType)throw Error();
          full=schedule.logisticType==='fulfillment';
        }
      }catch{errors.add('shipments:invalid');}
      await db`update ml_private.full_orders set is_full=${full},checked=now()
        where org=${org} and account=${account} and id=${row.id} and shipment=${row.shipment} and is_full is null`;
    }));
  }
  if(state.reportDay!==today||!state.through){
    const [row]=await db`select ml_private.full_summary(${org},${account},'daily') as data,
      (select coalesce(jsonb_agg(ml_private.full_shipment_json(s)),'[]') from ml_private.full_shipments s
        where (org,account)=(${org},${account})) shipments`;
    const data:Data={...row.data,shipments:row.shipments};
    const items=analyze(data).filter(i=>i.inventory);
    const idle=day(data.now,data.settings.idle-1);
    const selling=new Set(data.sales.filter(s=>s.full&&s.day>=idle).map(s=>s.id));
    const critical=items.filter(i=>i.risk==='critical').length;
    const slow=items.filter(i=>i.available&&data.since&&data.since<=idle&&!selling.has(i.id)).length;
    const aging=items.filter(i=>i.positiveSince&&i.positiveSince<=day(data.now,data.settings.aging)).length;
    const inbound=data.shipments.filter(s=>s.status==='discrepancy'||s.status==='checking'&&s.lines.some(l=>l.qty>l.received)).length;
    const alerts=[critical&&critical+' itens críticos',slow&&slow+' sem giro',aging&&aging+' para revisar custos de permanência',
      inbound&&inbound+' remessas com diferença',items.filter(i=>i.send).length+' itens com sugestão de reposição'].filter(Boolean) as string[];
    if(items.some(i=>i.observed))await db`update ml_private.full_control set alerts=${db.json(alerts)},
      cursor_state=cursor_state||jsonb_build_object('reportDay',${today}::text) where cycle=${cycle}`;
  }
  return {errors:[...errors],waitingForOperations:operationCount===0,total:stocks.length,observed:Boolean(stocks.length||items.length||operations.length||sales.orders.length)};
}

export async function finishFull(db:Database,cycle:string,result:{errors:string[];total:number;observed:boolean;waitingForOperations?:boolean}){
  // Keep the partial-history notice on the FULL page. Only actual errors in this
  // run count towards the automation log, never the intervening cooldown cycles.
  const notices=result.waitingForOperations?[...result.errors,'operations:429']:result.errors;
  await db`with done as (
    update ml_private.full_control set errors=${db.json(notices)},finished=now(),
      successful=case when ${result.observed} or ${!result.errors.length} then now() else successful end
    where cycle=${cycle} and finished is null returning org,account)
    insert into ml_private.automation_log(org,account,kind,event,total,errors)
    select org,account,'full','completed',${result.total},${result.errors.length} from done`;
}
