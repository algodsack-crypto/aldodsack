import { syncFull, finishFull } from './full-sync.ts';
import { issue, safeInvoice, type Invoice } from './issuance.ts';
import { runAutomatic } from './automatic.ts';
import { dispatchLines, pickingDetails, labelPage, type DispatchFields } from './dispatch.ts';
import { database, encryption, required } from '../_shared/integrations/ml-server.ts';
import { loadProviderConfiguration } from '../_shared/integrations/provider-config.ts';
import { rotate } from '../mercado-livre-oauth/index.ts';
import { rotationStore } from '../mercado-livre-oauth/store.ts';
import { json, preflight, corsHeaders } from '../_shared/integrations/helpers.ts';
import { discoveryStart, discoverSales } from './discovery.ts';
import { existingInvoiceState, invoiceGroups, mapInBatches } from './groups.ts';
import { invoiceDocumentPath } from './documents.ts';
import { shipmentSchedule, slaDeadline, shipmentDispatched } from './agenda.ts';

type AgendaCache = { shipment_id:string|null; dispatch_at:string|null; label_available_at:string|null;
  shipment_status:string|null; shipment_substatus:string|null; logistic_type:string|null; remote_order_status:string|null;
  checked_at:string; sla_checked_at:string|null };
type Order = { id:string; external_order_id:string; marketplace_account_id:string; status:string; source:'order'|'snapshot';
  snapshot_kind:string|null; snapshot_status:string|null; snapshot_shipment_id:string|null; snapshot_pack:string|null; agenda:AgendaCache|null };
const locallyCancelled=(order:Order)=>order.status==='cancelled'||order.snapshot_status==='cancelled';
const cachedCancellation=(row:AgendaCache|null)=>row?.remote_order_status==='cancelled'||row?.shipment_status==='cancelled';
type RemoteOrder = DispatchFields & { id:number; seller?:{id:number}; status:string; pack_id?:number|null; shipping?:{id:number|null} };
const validUuid = (value:unknown):value is string => typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const validId = (value:unknown):value is string => typeof value==='string'&&/^[1-9]\d*$/.test(value)&&Number.isSafeInteger(Number(value));
class ShipmentCheckError extends Error {
  constructor(shipment:string){super('dispatch_check');this.shipment=shipment}
  shipment:string;
}
async function forShipment<T>(paired:boolean,shipment:string,read:()=>Promise<T>){
  try{return await read()}
  catch(error){if(!paired)throw error;throw new ShipmentCheckError(shipment)}
}
class InvoiceLookupError extends Error {
  readonly status:number;
  constructor(status:number){super('invoice_lookup_failed');this.status=status}
}

async function authenticate(request:Request,org:string){
  const bearer=request.headers.get('authorization');if(!bearer?.startsWith('Bearer '))return null;
  const response=await fetch(required('SUPABASE_URL')+'/auth/v1/user',{redirect:'error',headers:{Authorization:bearer,apikey:required('SUPABASE_ANON_KEY')}});
  if(!response.ok)return null;
  const user=await response.json();
  let claims;
  try{claims=JSON.parse(atob(bearer.split('.')[1].replaceAll('-','+').replaceAll('_','/')))}catch{return null}
  return claims.session_id&&claims.sub===user.id?String(user.id):null;
}

Deno.serve(async request=>{
  const options=preflight(request);if(options)return options;
  if(request.method!=='POST')return json({},405);
  const db=database();
  try{
    const body=await request.json() as Record<string,unknown>;
    const action=body.action,ids=Array.isArray(body.orderIds)?body.orderIds:[],scan=action==='discover';
    if(action==='full_sync'){
      const cycle=body.cycle;
      if(!validUuid(cycle)||Object.keys(body).length!==2)return json({},403);
      const [run]=await db`update ml_private.full_control set started=now()
        where cycle=${cycle} and not paused and started is null and queued>now()-interval '2 minutes'
        returning org,account,cursor_state`;
      if(!run)return json({},403);
      try{
        const result=await processAccount(run.org,run.account,[],cycle,run.cursor_state);
        if(!result.ok)await finishFull(db,cycle,{total:0,observed:false,errors:['connection:'+result.status]});
        return result;
      }catch{
        await finishFull(db,cycle,{total:0,observed:false,errors:['sync:failed']});
        return json({error:'full_unavailable'},503);
      }
    }
    if(body.action==='automatic'){
      if(!validUuid(body.cycle)||Object.keys(body).length!==2)return json({},403);
      const [run]=await db`update ml_private.invoice_automation set started_at=now()
        where cycle=${body.cycle} and enabled and started_at is null and queued_at>now()-interval '2 minutes'
        returning org,account`;
      if(!run)return json({},403);
      return await processAccount(run.org,run.account,[],body.cycle);
    }
    const org=body.org;
    if(!validUuid(org)||typeof action!=='string'||!['accounts','discover','agenda','status','emit','document','label','dispatch','dispatch_items'].includes(action))
      return json({error:'invalid_request'},400);
    if(scan&&(!validUuid(body.account)||typeof body.part!=='number'||!Number.isInteger(body.part)||body.part<0||body.part>=30||
      typeof body.through!=='number'||!Number.isSafeInteger(body.through)||body.through>Date.now()||Date.now()-body.through>3600000))
      return json({error:'invalid_window'},400);
    if(!scan&&action!=='accounts'&&(ids.length<1||ids.length>50||
      ids.some(id=>!validUuid(id))||new Set(ids).size!==ids.length))return json({error:'invalid_request'},400);
    const actor=await authenticate(request,org);if(!actor)return json({error:'unauthorized'},401);
    const permission=action==='emit'?'write':'read';
    const [allowed]=await db`select 1 from organization_members m where m.organization_id=${org} and m.user_id=${actor}
      and exists(select 1 from role_permissions p where p.role=m.business_role and (p.module='orders' or p.module='*')
        and (p.action=${permission} or p.action='*'))`;
    if(!allowed)return json({error:'forbidden'},403);
    // Clientes antigos ainda solicitam as outras 29 partes do histórico.
    if(scan&&body.part!==0)return json({count:0});
    if(action==='accounts'){
      const accounts=await db`select m.account from ml_private.accounts m join marketplace_accounts a
        on(a.organization_id,a.channel,a.id)=(m.org,'ML',m.account)
        where m.org=${org} and a.status='connected' and not m.recovery order by m.account`;
      return json({accountIds:accounts.map(row=>row.account),through:Date.now()});
    }
    // Only fetch the latest snapshot for each selected ERP order. Resolve cancellations
    // after choosing the latest version, including for the snapshot-only branch below.
    const orders=scan?[]:await db`select o.id,o.external_order_id,o.marketplace_account_id,o.status::text,'order'::text source,
        s.kind snapshot_kind,s.payload->>'status' snapshot_status,s.payload->>'shipmentId' snapshot_shipment_id,s.payload->>'pack' snapshot_pack,
        to_jsonb(a) agenda
      from public.orders o
      left join lateral (
        select f.kind,f.payload from ml_private.fiscal_sales f
        where (f.org,f.account,f.id)=(o.organization_id,o.marketplace_account_id,o.external_order_id)
        limit 1
      ) s on true
      left join ml_private.fiscal_agenda a on (a.org,a.order_id)=(o.organization_id,o.id)
      where o.organization_id=${org} and o.channel='ML' and o.id=any(${ids}::uuid[])
      union all
      select ml_private.fiscal_snapshot_id(s.org,s.account,s.id),s.id,s.account,coalesce(o.status::text,s.payload->>'status'),
        'snapshot'::text,s.kind,s.payload->>'status',s.payload->>'shipmentId',s.payload->>'pack',to_jsonb(a)
      from ml_private.fiscal_sales s
      left join public.orders o on o.organization_id=s.org and o.channel='ML' and o.external_order_id=s.id
      left join ml_private.fiscal_snapshot_agenda a on (a.org,a.account,a.external_order_id)=(s.org,s.account,s.id)
      where s.org=${org}
        and (s.payload->>'status'='paid' or (${action==='agenda'} and s.payload->>'status'='cancelled'))
        and ml_private.fiscal_snapshot_id(s.org,s.account,s.id)=any(${ids}::uuid[])
        and (o.id is null or (${action==='agenda'} and o.marketplace_account_id=s.account
          and o.status::text<>s.payload->>'status'))` as unknown as Order[];
    if((!scan&&orders.length!==ids.length)||orders.some(o=>!o.marketplace_account_id||!validId(o.external_order_id)))return json({error:'orders_unavailable'},400);
    const accountIds=scan?[body.account as string]:[...new Set(orders.map(o=>o.marketplace_account_id))];
    if(accountIds.length!==1)return json({error:'select_one_account'},400);
    if(new Set(orders.map(o=>o.external_order_id)).size!==orders.length)return json({error:'invalid_request'},400);
    if((action==='emit'||action==='label'||action==='dispatch')&&orders.some(o=>locallyCancelled(o)||cachedCancellation(o.agenda)))
      return json({error:'order_cancelled'},409);
    return await processAccount(org,accountIds[0],orders);

    async function processAccount(org:string,account:string,orders:Order[],cycle?:string,fullState?:Parameters<typeof syncFull>[6]){
    const configuration=await loadProviderConfiguration(db,org,'ML');
    if(!configuration?.clientId||!configuration.clientSecret)return json({error:'integration_unavailable'},503);
    let [stored]=await db`select m.* from ml_private.accounts m join marketplace_accounts a
      on(a.organization_id,a.channel,a.id)=(m.org,'ML',m.account)
      where m.org=${org} and m.account=${account} and a.status='connected' and not m.recovery`;
    if(!stored)return json({error:'reconnect_required'},409);
    const vault=encryption(configuration.encryptionKey);
    if(+stored.expires_at<=Date.now()+60000){
      await rotate({clientId:configuration.clientId,clientSecret:configuration.clientSecret,redirect:configuration.redirect},
        rotationStore(db,vault,org,String(stored.seller)),account,fetch);
      [stored]=await db`select * from ml_private.accounts where org=${org} and account=${account} and not recovery`;
      if(!stored)return json({error:'reconnect_required'},409);
    }
    const token=(await vault.open(stored.cipher,org+'/'+account)).access_token as string;
    const seller=String(stored.seller),base='https://api.mercadolibre.com';
    async function api(path:string,method='GET',payload?:unknown){
      const response=await fetch(base+path,{method,redirect:'error',...(cycle?{signal:AbortSignal.timeout(10000)}:{}),headers:{Authorization:'Bearer '+token,
        ...(path.startsWith('/shipments/')?{'X-Format-New':'true'}:{}),
        ...(payload===undefined?{}:{'Content-Type':'application/json'})},...(payload===undefined?{}:{body:JSON.stringify(payload)})});
      return response;
    }
    if(action==='full_sync'&&cycle&&fullState){
      const result=await syncFull(db,org,account,cycle,seller,api,fullState);
      await finishFull(db,cycle,result);
      return json({ok:true});
    }
    if(scan){
      const through=body.through as number;
      const count=await discoverSales(api,seller,discoveryStart(through),through,async rows=>{
        await db`insert into ml_private.snapshots as stored(org,account,kind,id,updated,payload)
          select ${org}::uuid,${account}::uuid,'fiscal_order',sale->>'id',(sale->>'updatedAt')::timestamptz,sale
          from jsonb_array_elements(${db.json(rows)}::jsonb) as sale
          on conflict(org,account,kind,id) do update set updated=excluded.updated,payload=excluded.payload
          where excluded.updated>stored.updated or (excluded.updated=stored.updated and
            not (stored.payload ? 'lines') and excluded.payload ? 'lines')`;
      });
      return json({count});
    }
    async function invoiceFor(id:string){
      const response=await api(`/users/${seller}/invoices/orders/${id}`);
      if(response.status===404)return null;
      if(!response.ok)throw new InvoiceLookupError(response.status);
      const value=await response.json() as Invoice|Invoice[];
      if(Array.isArray(value)){
        if(value.length>1&&cycle)throw Error('multiple_invoices');
        return value[0]??null;
      }
      if(!value||typeof value!=='object')throw Error('invalid_invoice');
      return value;
    }
    async function orderFor(id:string){
      const response=await api('/orders/'+id);
      if(!response.ok)throw Error('order_lookup_failed');
      const value=await response.json() as RemoteOrder;
      if(String(value.id)!==id||String(value.seller?.id)!==seller)throw Error('order_ownership');
      return value;
    }
    async function shipmentFor(id:string,allowMissing=false){
      const response=await api('/shipments/'+id);
      if(allowMissing&&response.status===404)return null;
      if(!response.ok)throw Error('shipment_unavailable');
      const payload=await response.json();
      const schedule=shipmentSchedule(payload,id,seller);
      const limit=payload.lead_time?.estimated_handling_limit?.date;
      return {...schedule,handlingLimit:typeof limit==='string'&&Number.isFinite(Date.parse(limit))?new Date(limit).toISOString():null};
    }
    const post=(orders:number[])=>api('/users/'+seller+'/invoices/orders','POST',{orders});
    if(cycle){
      const summary=await runAutomatic({db,org,account},cycle,{orderFor,shipmentFor,invoiceFor,post,
        packFor:async id=>{
          const response=await api('/packs/'+id);
          if(!response.ok)throw Error('pack_lookup_failed');
          const value=await response.json();
          if(String(value.id)!==id||!Array.isArray(value.orders))throw Error('pack_mismatch');
          return value.orders.map((row:{id:number})=>String(row.id)) as string[];
        }});
      await db`update ml_private.invoice_automation set finished_at=now(),summary=${db.json(summary)}
        where org=${org} and account=${account} and cycle=${cycle}`;
      return json(summary);
    }
    if(action==='agenda'){
      const force=body.force===true;
      const stats={cached:0,posted:0,cancelled:0,full:0,missingDeadline:0,reusedDeadline:0,failed:0,concurrent:0};
      const results=await mapInBatches(orders,5,async order=>{
        const row=order.agenda,localCancelled=locallyCancelled(order);
        const completed=shipmentDispatched(row?.shipment_status??null,row?.shipment_substatus??null)||cachedCancellation(row);
        const maxAge=completed?24*60*60_000:5*60_000;
        const fresh=row&&(!localCancelled||row.remote_order_status==='cancelled')&&
          (cachedCancellation(row)?row.shipment_id&&row.sla_checked_at:row.logistic_type&&(completed||row.sla_checked_at))&&
          Date.now()-Date.parse(row.checked_at)<maxAge;
        const cached={orders:[order.external_order_id],shipmentId:row?.shipment_id??null,
          dispatchAt:row?.dispatch_at??null,labelAt:row?.label_available_at??null,
          shipmentStatus:row?.shipment_status??null,shipmentSubstatus:row?.shipment_substatus??null,
          logisticType:row?.logistic_type??null,orderStatus:localCancelled?'cancelled':row?.remote_order_status??null};
        if(!force&&fresh){stats.cached++;return cached;}
        let orderStatus=cached.orderStatus;
        try{
          const value=await orderFor(order.external_order_id);
          if(!localCancelled&&typeof value.status==='string'&&value.status)orderStatus=value.status;
          const cancelled=orderStatus==='cancelled';
          const shipmentId=value.shipping?.id!=null?String(value.shipping.id):
            cancelled||cachedCancellation(row)?cached.shipmentId??order.snapshot_shipment_id:null;
          if(shipmentId!=null&&!validId(shipmentId))throw Error('invalid_shipment');
          if(!shipmentId&&!cancelled&&cached.shipmentId)throw Error('missing_shipment');
          const shipment=shipmentId?await shipmentFor(shipmentId,cancelled):null;
          const preserve=cancelled||shipment?.shipmentStatus==='cancelled'||
            (!shipment?.shipmentStatus&&cached.shipmentStatus==='cancelled');
          const changed=row?.shipment_id&&row.shipment_id!==shipmentId;
          const previous=preserve&&!changed?row:null;
          const labelAt=shipment?.labelAt??previous?.label_available_at??null;
          const shipmentStatus=shipment?.shipmentStatus||previous?.shipment_status||null;
          const shipmentSubstatus=shipment?.shipmentSubstatus||previous?.shipment_substatus||null;
          const logisticType=shipment?.logisticType||previous?.logistic_type||'';
          const closed=logisticType==='fulfillment'||shipmentSubstatus==='in_warehouse'||
            shipmentDispatched(shipmentStatus,shipmentSubstatus);
          const sameShipment=!!shipmentId&&shipmentId===cached.shipmentId;
          let dispatchAt=sameShipment?cached.dispatchAt:null;
          let slaCheckedAt=previous?.sla_checked_at??null;
          if(shipmentId){
            if(preserve||!closed){
              const slaResponse=await api('/shipments/'+shipmentId+'/sla');
              if(!slaResponse.ok&&slaResponse.status!==404&&!(preserve&&slaResponse.status===400))throw Error('sla_unavailable');
              const deadline=slaResponse.ok?slaDeadline(await slaResponse.json()):null;
              if(!deadline&&dispatchAt)stats.reusedDeadline++;
              dispatchAt=deadline??dispatchAt??shipment?.handlingLimit??null;
            }
            slaCheckedAt=new Date().toISOString();
          }
          // A different shipment cannot inherit fields from the original one.
          if(preserve&&changed&&((row.dispatch_at&&!dispatchAt)||(row.label_available_at&&!labelAt)||
            (row.shipment_status&&!shipmentStatus)||(row.shipment_substatus&&!shipmentSubstatus)||
            (row.logistic_type&&!logisticType)))throw Error('incomplete_replacement_shipment');
          // Bind the original ISO timestamp as text. A JS Date would drop PostgreSQL microseconds.
          const saved=order.source==='snapshot'?
            await db`insert into ml_private.fiscal_snapshot_agenda as current_agenda(org,account,kind,external_order_id,shipment_id,dispatch_at,label_available_at,
              shipment_status,shipment_substatus,logistic_type,checked_at,sla_checked_at,remote_order_status)
              values(${org},${account},${order.snapshot_kind},${order.external_order_id},${shipmentId},${dispatchAt},${labelAt},${shipmentStatus},${shipmentSubstatus},${logisticType},now(),${slaCheckedAt},${orderStatus})
              on conflict(org,account,external_order_id) do update set kind=excluded.kind,shipment_id=excluded.shipment_id,
                dispatch_at=excluded.dispatch_at,label_available_at=excluded.label_available_at,
                shipment_status=excluded.shipment_status,shipment_substatus=excluded.shipment_substatus,
                logistic_type=excluded.logistic_type,checked_at=now(),sla_checked_at=excluded.sla_checked_at,
                remote_order_status=excluded.remote_order_status
                where current_agenda.checked_at=${row?.checked_at??null}::text::timestamptz returning 1`:
            await db`insert into ml_private.fiscal_agenda as current_agenda(org,order_id,shipment_id,dispatch_at,label_available_at,shipment_status,shipment_substatus,logistic_type,checked_at,sla_checked_at,remote_order_status)
              values(${org},${order.id},${shipmentId},${dispatchAt},${labelAt},${shipmentStatus},${shipmentSubstatus},${logisticType},now(),${slaCheckedAt},${orderStatus})
              on conflict(org,order_id) do update set shipment_id=excluded.shipment_id,dispatch_at=excluded.dispatch_at,
                label_available_at=excluded.label_available_at,shipment_status=excluded.shipment_status,
                shipment_substatus=excluded.shipment_substatus,logistic_type=excluded.logistic_type,
                checked_at=now(),sla_checked_at=excluded.sla_checked_at,remote_order_status=excluded.remote_order_status
                where current_agenda.checked_at=${row?.checked_at??null}::text::timestamptz returning 1`;
          if(!saved.length)stats.concurrent++;
          if(preserve)stats.cancelled++;
          else if(logisticType==='fulfillment')stats.full++;
          else if(closed)stats.posted++;
          else if(!dispatchAt)stats.missingDeadline++;
          return {orders:[order.external_order_id],shipmentId,dispatchAt,labelAt,shipmentStatus,shipmentSubstatus,logisticType,orderStatus};
        }catch{
          stats.failed++;
          if(!force&&orderStatus!=='cancelled'&&(row?.logistic_type==='fulfillment'||row?.shipment_substatus==='in_warehouse'))return cached;
          return {...cached,orderStatus,error:'Prazo indisponível no Mercado Livre.'};
        }
      });
      // Only aggregate diagnostics, no customer data or order identifiers.
      console.info('agenda_batch',JSON.stringify({size:orders.length,...stats}));
      return json({results});
    }
    if(action==='document'){
      if(orders.length!==1)return json({error:'select_one_order'},400);
      const order=orders[0],invoice=await invoiceFor(order.external_order_id);
      if(!invoice||invoice.status!=='authorized')return json({error:'invoice_not_authorized'},409);
      const kind=body.kind==='xml'?'xml':body.kind==='danfe'?'danfe':null;
      const path=kind?invoiceDocumentPath(invoice,seller,kind):null;
      if(!path)return json({error:'document_unavailable'},404);
      const file=await api(path);if(!file.ok)return json({error:'document_unavailable'},502);
      return new Response(file.body,{headers:{...corsHeaders,'Content-Type':kind==='xml'?'application/xml':'application/pdf',
        'Content-Disposition':`attachment; filename="NF-${order.external_order_id}.${kind==='xml'?'xml':'pdf'}"`,
        'Cache-Control':'no-store'}});
    }
    if(action==='status'){
      const attempts=await db`select order_ids,status,error_code from ml_private.invoice_attempts
        where org=${org} and account=${account} and order_ids ?| ${orders.map(o=>o.external_order_id)}::text[]`;
      const messages=new Map<string,string>();
      for(const attempt of attempts)for(const id of attempt.order_ids??[]){
        messages.set(id,attempt.status==='review'?'Emissão em conferência no Mercado Livre':
          attempt.status!=='rejected'?'Emissão solicitada. Aguardando o Mercado Livre.':
          ['temporary','429'].includes(attempt.error_code)?'Falha temporária. Aguardando nova tentativa.':'Emissão recusada. Confira os dados fiscais.');
      }
      return json({results:await mapInBatches(orders,5,async order=>{
      try{const invoice=await invoiceFor(order.external_order_id);
        return {orders:[order.external_order_id],invoice:invoice?safeInvoice(invoice):null,
          error:invoice?undefined:messages.get(order.external_order_id)};
      }catch(error){return {orders:[order.external_order_id],error:error instanceof InvoiceLookupError&&error.status===403
        ?'Acesso à NF-e negado pelo Mercado Livre (HTTP 403).':'Não foi possível consultar a NF-e.'}}
      })});
    }
    // Both the day ranking and the live manifest must use the same ERP variation keys.
    function resolveProducts(lines:(NonNullable<ReturnType<typeof dispatchLines>>[number]&{id:string})[]){
      return db`select x.id as order_id,coalesce('sku:'||v.sku||':'||v.id,
          coalesce('sku:'||coalesce(nullif(btrim(x.sku),''),nullif(btrim(lv.external_sku),''),
            case when x."variationId"='' then nullif(btrim(item.payload->>'sku'),'')
            else (select nullif(btrim(variant->>'sku'),'') from jsonb_array_elements(
              case when jsonb_typeof(item.payload->'variants')='array' then item.payload->'variants' end) variant
              where variant->>'id'=x."variationId" limit 1) end)||':','')||'ml:'||${account}::text||':'||x."listingId"||':'||x."variationId") as product_key,
          coalesce(p.name,nullif(x.title,''),x."listingId") as title,x.quantity
        from jsonb_to_recordset(${db.json(lines)}::jsonb)
          as x(id uuid,"listingId" text,"variationId" text,quantity integer,title text,sku text)
        left join public.listing_variations lv on (lv.organization_id,lv.channel,lv.account_id,lv.external_listing_id,lv.external_variation_id)=
          (${org},'ML',${account},x."listingId",x."variationId")
        left join ml_private.snapshots item on (item.org,item.account,item.kind,item.id)=(${org},${account},'item',x."listingId")
        left join public.listing_mappings m on (m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id)=
          (${org},'ML',${account},x."listingId",x."variationId")
        left join public.variations v on (v.organization_id,v.id)=(m.organization_id,m.variation_id)
        left join public.products p on (p.organization_id,p.id)=(v.organization_id,v.product_id)`;
    }
    if(action==='dispatch_items'){
      // Only header-only sales need this fallback. Resolve mappings just like the local queue.
      const rows=await mapInBatches(orders,5,async order=>{
        if(order.status!=='paid'||locallyCancelled(order)||cachedCancellation(order.agenda))return [];
        const value=await orderFor(order.external_order_id);
        if(value.status!=='paid'||String(value.shipping?.id)!==String(order.agenda?.shipment_id??order.snapshot_shipment_id))return [];
        return (dispatchLines(value)??[]).map(line=>({...line,id:order.id}));
      });
      const results=await resolveProducts(rows.flat());
      return json({results});
    }
    if(action==='dispatch'){
      const {kind,shipments:expected,format,preview}=body;
      const paired=body.paired===true;
      if(paired&&kind==='label'&&format!=='zpl2')return json({error:'invalid_request'},400);
      if((kind!=='sheet'&&kind!=='label')||!Array.isArray(expected)||expected.length!==ids.length||
        !expected.every(validId))return json({error:'invalid_request'},400);
      const shipments=[...new Set(expected)];
      if(shipments.length>20||(format!==undefined&&(kind!=='label'||format!=='zpl2'))||
        (preview!==undefined&&(format!=='zpl2'||typeof preview!=='boolean'))||
        (preview===true&&shipments.length!==1))return json({error:'invalid_request'},400);
      const remote=await mapInBatches(orders,5,order=>forShipment(paired,expected[ids.indexOf(order.id)],async()=>{
        const value=await orderFor(order.external_order_id);
        const shipment=String(value.shipping?.id??'');
        if(order.status!=='paid'||value.status!=='paid'||shipment!==expected[ids.indexOf(order.id)]||
          (order.snapshot_pack!=null&&String(value.pack_id)!==order.snapshot_pack))throw Error('dispatch_changed');
        if(paired&&!dispatchLines(value))throw Error('missing_items');
        return {id:order.external_order_id,local:order.id,shipment,value};
      }));
      const products=paired?await resolveProducts(remote.flatMap(row=>{
        const lines=dispatchLines(row.value);
        if(!lines)throw Error('missing_items');
        return lines.map(line=>({...line,id:row.local}));
      })):[];
      const results=await mapInBatches(shipments,4,shipment=>forShipment(paired,shipment,async()=>{
        const state=await shipmentFor(shipment);
        if(!state||state.logisticType==='fulfillment'||state.shipmentStatus!=='ready_to_ship'||
          !['ready_to_print','printed'].includes(state.shipmentSubstatus??''))throw Error('dispatch_changed');
        const rows=remote.filter(line=>line.shipment===shipment);
        for(const pack of new Set(rows.map(row=>row.value.pack_id))){
          if(pack==null)continue;
          if(!validId(String(pack)))throw Error('invalid_pack');
          const response=await api('/packs/'+pack);
          if(!response.ok)throw Error('pack_unavailable');
          const data=await response.json() as {id?:number;orders?:Array<{id:number}>};
          const members=rows.filter(row=>row.value.pack_id===pack);
          if((data.id!=null&&String(data.id)!==String(pack))||data.orders?.length!==members.length||
            members.some(row=>!data.orders!.some(order=>String(order.id)===row.id)))throw Error('incomplete_pack');
        }
        const orders=rows.map(row=>({id:row.id,pack:row.value.pack_id==null?null:String(row.value.pack_id),
          ...(kind==='sheet'||paired?pickingDetails(row.value):{}),
          ...(paired?{products:products.filter(item=>item.order_id===row.local)}:{})}));
        if(kind==='sheet')return {shipment,orders};
        // Fetch each shipment separately so both formats refer to the same label.
        const path='/shipment_labels?shipment_ids='+shipment+'&response_type=';
        const zpl2=format==='zpl2'?await labelPage(await api(path+'zpl2'),'zpl2'):undefined;
        const pdf=format===undefined||preview===true?await labelPage(await api(path+'pdf')):undefined;
        return {shipment,orders,zpl2,pdf};
      }));
      return json({results});
    }
    if(action!=='emit'&&action!=='label')return json({error:'invalid_request'},400);
    const remoteOrders=await mapInBatches(orders,5,async order=>{
      const value=await orderFor(order.external_order_id);
      const shipmentId=String(value.shipping?.id??'');
      const shipment=value.status==='paid'&&validId(shipmentId)?await shipmentFor(shipmentId):null;
      const hasShipment=value.shipping?.id!=null||!!order.snapshot_shipment_id||!!order.agenda?.shipment_id;
      const blocked=value.status!=='paid'||order.status!=='paid'||
        (hasShipment&&(!shipment?.shipmentStatus||shipment.shipmentStatus==='cancelled'));
      return {id:order.external_order_id,pack_id:value.pack_id,expectedPack:order.snapshot_pack,shipmentId,blocked};
    });
    if(action==='label'){
      if(remoteOrders.some(order=>order.blocked||!order.shipmentId))return json({error:'label_unavailable'},409);
      const shipmentIds=[...new Set(remoteOrders.map(order=>order.shipmentId))];
      const file=await api(`/shipment_labels?shipment_ids=${shipmentIds.join(',')}&response_type=pdf`);
      if(!file.ok)return json({error:'label_unavailable'},409);
      return new Response(file.body,{headers:{...corsHeaders,'Content-Type':'application/pdf',
        'Content-Disposition':'attachment; filename="Etiquetas-Mercado-Livre.pdf"'}});
    }
    if(remoteOrders.some(o=>o.pack_id!=null&&(!Number.isSafeInteger(o.pack_id)||o.pack_id<=0)||
      o.expectedPack!=null&&String(o.pack_id)!==o.expectedPack))return json({error:'pack_mismatch'},409);
    const packIds=[...new Set(remoteOrders.map(o=>o.pack_id).filter((id):id is number=>Number.isSafeInteger(id)&&Number(id)>0))];
    const packs=new Map<number,string[]>();
    for(const pack of packIds){
      const response=await api('/packs/'+pack);if(!response.ok)throw Error('pack_lookup_failed');
      const value=await response.json() as {id?:number;orders?:Array<{id:number}>};
      if(value.id!=null&&String(value.id)!==String(pack))return json({error:'pack_mismatch'},409);
      packs.set(pack,(value.orders??[]).map(o=>String(o.id)));
    }
    const groups=invoiceGroups(remoteOrders,packs);
    async function processGroup(group:typeof groups[number]){
      if(group.ids.some(id=>remoteOrders.find(o=>o.id===id)?.blocked!==false))
        return {orders:group.ids,error:'Pedido sem pagamento confirmado ou envio indisponível.'};
      const existing=await mapInBatches(group.ids,5,invoiceFor);
      const invoiceState=existingInvoiceState(existing);
      if(invoiceState==='partial')return {orders:group.ids,error:'NF-e encontrada apenas em parte do carrinho. Confira as notas no Mercado Livre.'};
      if(invoiceState==='divergent')return {orders:group.ids,error:'Notas divergentes no carrinho. Confira as notas no Mercado Livre.'};
      if(invoiceState==='complete')return {orders:group.ids,invoice:safeInvoice(existing[0]!),source:'existing'};
      if(!group.complete)return {orders:group.ids,error:'Selecione todos os pedidos do mesmo carrinho para emitir uma única NF-e.'};
      return issue({db,org,account},group,post);
    }
    const results=await mapInBatches(groups,3,processGroup);
    return json({results});
    }
  }catch(error){
    if(error instanceof ShipmentCheckError)return json({error:'dispatch_check',shipment:error.shipment},503);
    if(error instanceof InvoiceLookupError)return json({error:error.status===403?'invoice_access_denied':
      error.status===401?'reconnect_required':'invoice_lookup_failed',provider_status:error.status},
      error.status===403?403:error.status===401?409:502);
    return json({error:'invoice_service_unavailable'},503);
  }finally{await db.end()}
});
