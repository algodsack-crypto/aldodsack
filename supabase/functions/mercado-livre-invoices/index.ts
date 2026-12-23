import { database, encryption, required } from '../_shared/integrations/ml-server.ts';
import { loadProviderConfiguration } from '../_shared/integrations/provider-config.ts';
import { rotate } from '../mercado-livre-oauth/index.ts';
import { rotationStore } from '../mercado-livre-oauth/store.ts';
import { json, preflight, corsHeaders } from '../_shared/integrations/helpers.ts';
import { existingInvoiceState, invoiceGroups, mapInBatches } from './groups.ts';
import { invoiceDocumentPath } from './documents.ts';
import { shipmentSchedule, slaDeadline, shipmentDispatched } from './agenda.ts';

type Order = { id:string; external_order_id:string; marketplace_account_id:string; status:string; source:'order'|'snapshot' };
type RemoteOrder = { id:number; seller?:{id:number}; status:string; pack_id?:number|null; shipping?:{id:number|null} };
type Invoice = { id?:number|string; site_id?:string; status?:string; invoice_number?:number; invoice_series?:string;
  attributes?:{invoice_key?:string;danfe_location?:string;xml_location?:string}; errors?:Array<{code?:string;description?:string}> };
const validUuid = (value:unknown):value is string => typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const validId = (value:unknown):value is string => typeof value==='string'&&/^[1-9]\d*$/.test(value)&&Number.isSafeInteger(Number(value));
const safeInvoice = (value:Invoice)=>({status:value.status??'unknown',id:String(value.id??''),number:value.invoice_number??null,
  series:value.invoice_series??null,key:value.attributes?.invoice_key??null,
  error:value.errors?.map(item=>item.description??item.code??'Erro fiscal').join('; ')||null});
class InvoiceLookupError extends Error { constructor(readonly status:number){super('invoice_lookup_failed')} }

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
    const org=body.org,action=body.action,ids=body.orderIds;
    if(!validUuid(org)||!['agenda','status','emit','document','label'].includes(String(action))||!Array.isArray(ids)||
      ids.length<1||ids.length>50||ids.some(id=>!validUuid(id))||new Set(ids).size!==ids.length)return json({error:'invalid_request'},400);
    const actor=await authenticate(request,org);if(!actor)return json({error:'unauthorized'},401);
    const permission=action==='emit'?'write':'read';
    const [allowed]=await db`select 1 from organization_members m where m.organization_id=${org} and m.user_id=${actor}
      and exists(select 1 from role_permissions p where p.role=m.business_role and (p.module='orders' or p.module='*')
        and (p.action=${permission} or p.action='*'))`;
    if(!allowed)return json({error:'forbidden'},403);
    const orders=await db`select id,external_order_id,marketplace_account_id,status::text,'order'::text source from public.orders
      where organization_id=${org} and channel='ML' and id=any(${ids}::uuid[])
      union all
      select ml_private.fiscal_snapshot_id(s.org,s.account,s.id),s.id,s.account,s.payload->>'status','snapshot'::text
      from ml_private.snapshots s where s.org=${org} and s.kind='order' and s.payload->>'status'='paid'
        and ml_private.fiscal_snapshot_id(s.org,s.account,s.id)=any(${ids}::uuid[])
        and not exists(select 1 from public.orders o
          where o.organization_id=s.org and o.channel='ML' and o.external_order_id=s.id)` as unknown as Order[];
    if(orders.length!==ids.length||orders.some(o=>!o.marketplace_account_id||!validId(o.external_order_id)))return json({error:'orders_unavailable'},400);
    const accountIds=[...new Set(orders.map(o=>o.marketplace_account_id))];
    if(accountIds.length!==1)return json({error:'select_one_account'},400);
    const account=accountIds[0],configuration=await loadProviderConfiguration(db,org,'ML');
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
      const response=await fetch(base+path,{method,redirect:'error',headers:{Authorization:'Bearer '+token,
        ...(path.startsWith('/shipments/')?{'X-Format-New':'true'}:{}),
        ...(payload===undefined?{}:{'Content-Type':'application/json'})},...(payload===undefined?{}:{body:JSON.stringify(payload)})});
      return response;
    }
    async function invoiceFor(id:string){
      const response=await api(`/users/${seller}/invoices/orders/${id}`);
      if(response.status===404)return null;
      if(!response.ok)throw new InvoiceLookupError(response.status);
      const value=await response.json() as Invoice|Invoice[];
      return Array.isArray(value)?value[0]??null:value;
    }
    if(action==='agenda'){
      const snapshotIds=orders.filter(order=>order.source==='snapshot').map(order=>order.external_order_id);
      const [canonicalCache,snapshotCache]=await Promise.all([
        db`select * from ml_private.fiscal_agenda where org=${org} and order_id=any(${ids}::uuid[])`,
        snapshotIds.length?db`select ml_private.fiscal_snapshot_id(org,account,external_order_id) order_id,
          shipment_id,dispatch_at,label_available_at,shipment_status,shipment_substatus,logistic_type,checked_at,sla_checked_at,
          remote_order_status
          from ml_private.fiscal_snapshot_agenda where org=${org} and external_order_id=any(${snapshotIds}::text[])`:[],
      ]);
      const cached=[...canonicalCache,...snapshotCache];
      const byId=new Map(cached.map(row=>[String(row.order_id),row]));
      const results=await mapInBatches(orders,5,async order=>{
        const row=byId.get(order.id);
        const completed=shipmentDispatched(row?.shipment_status??null,row?.shipment_substatus??null)||
          row?.shipment_status==='cancelled'||row?.remote_order_status==='cancelled';
        const maxAge=completed?24*60*60_000:5*60_000;
        const fresh=row&&(!!row.logistic_type||row.remote_order_status==='cancelled')&&
          (completed||row.sla_checked_at)&&Date.now()-new Date(row.checked_at).getTime()<maxAge;
        if(fresh)return {orders:[order.external_order_id],dispatchAt:row.dispatch_at,labelAt:row.label_available_at,
          shipmentStatus:row.shipment_status,shipmentSubstatus:row.shipment_substatus,logisticType:row.logistic_type,
          orderStatus:row.remote_order_status};
        try{
          const remote=await api('/orders/'+order.external_order_id);
          if(!remote.ok)throw Error('order_unavailable');
          const value=await remote.json() as RemoteOrder;
          if(String(value.id)!==order.external_order_id||String(value.seller?.id)!==seller)throw Error('order_ownership');
          const orderStatus=typeof value.status==='string'?value.status:null;
          let shipmentId:string|null=null,dispatchAt:string|null=null,labelAt:string|null=null,slaCheckedAt:string|null=null;
          let shipmentStatus:string|null=null,shipmentSubstatus:string|null=null,logisticType='';
          if(orderStatus!=='cancelled'&&value.shipping?.id){
            shipmentId=String(value.shipping.id);
            const response=await api('/shipments/'+shipmentId);
            if(!response.ok)throw Error('shipment_unavailable');
            const shipment=shipmentSchedule(await response.json(),shipmentId,seller);
            labelAt=shipment.labelAt;
            shipmentStatus=shipment.shipmentStatus;shipmentSubstatus=shipment.shipmentSubstatus;logisticType=shipment.logisticType;
            if(logisticType==='fulfillment'||shipmentSubstatus==='in_warehouse'||
              shipmentDispatched(shipmentStatus,shipmentSubstatus))slaCheckedAt=new Date().toISOString();
            else if(shipmentStatus!=='cancelled'){
              const slaResponse=await api('/shipments/'+shipmentId+'/sla');
              if(!slaResponse.ok&&slaResponse.status!==404)throw Error('sla_unavailable');
              if(slaResponse.ok)dispatchAt=slaDeadline(await slaResponse.json());
              slaCheckedAt=new Date().toISOString();
            }
          }
          if(order.source==='snapshot'){
            await db`insert into ml_private.fiscal_snapshot_agenda(org,account,external_order_id,shipment_id,dispatch_at,label_available_at,
              shipment_status,shipment_substatus,logistic_type,checked_at,sla_checked_at,remote_order_status)
              values(${org},${account},${order.external_order_id},${shipmentId},${dispatchAt},${labelAt},${shipmentStatus},${shipmentSubstatus},${logisticType},now(),${slaCheckedAt},${orderStatus})
              on conflict(org,account,external_order_id) do update set shipment_id=excluded.shipment_id,
                dispatch_at=excluded.dispatch_at,label_available_at=excluded.label_available_at,
                shipment_status=excluded.shipment_status,shipment_substatus=excluded.shipment_substatus,
                logistic_type=excluded.logistic_type,checked_at=now(),sla_checked_at=excluded.sla_checked_at,
                remote_order_status=excluded.remote_order_status`;
          }else{
            await db`insert into ml_private.fiscal_agenda(org,order_id,shipment_id,dispatch_at,label_available_at,shipment_status,shipment_substatus,logistic_type,checked_at,sla_checked_at,remote_order_status)
              values(${org},${order.id},${shipmentId},${dispatchAt},${labelAt},${shipmentStatus},${shipmentSubstatus},${logisticType},now(),${slaCheckedAt},${orderStatus})
              on conflict(org,order_id) do update set shipment_id=excluded.shipment_id,dispatch_at=excluded.dispatch_at,
                label_available_at=excluded.label_available_at,shipment_status=excluded.shipment_status,
                shipment_substatus=excluded.shipment_substatus,logistic_type=excluded.logistic_type,
                checked_at=now(),sla_checked_at=excluded.sla_checked_at,remote_order_status=excluded.remote_order_status`;
          }
          return {orders:[order.external_order_id],dispatchAt,labelAt,shipmentStatus,shipmentSubstatus,logisticType,orderStatus};
        }catch{
          if(row?.logistic_type==='fulfillment'||row?.shipment_substatus==='in_warehouse')
            return {orders:[order.external_order_id],dispatchAt:row.dispatch_at,labelAt:row.label_available_at,
              shipmentStatus:row.shipment_status,shipmentSubstatus:row.shipment_substatus,logisticType:row.logistic_type,
              orderStatus:row.remote_order_status};
          return {orders:[order.external_order_id],error:'Prazo indisponível no Mercado Livre.'};
        }
      });
      return json({results});
    }
    if(action==='document'||action==='label'){
      if(action==='label'){
        const shipmentIds=[];
        for(const order of orders){
          const remote=await api('/orders/'+order.external_order_id);if(!remote.ok)return json({error:'order_unavailable'},502);
          const data=await remote.json() as RemoteOrder;
          if(String(data.seller?.id)!==seller||!data.shipping?.id)return json({error:'label_unavailable'},409);
          shipmentIds.push(data.shipping.id);
        }
        const file=await api(`/shipment_labels?shipment_ids=${[...new Set(shipmentIds)].join(',')}&response_type=pdf`);
        if(!file.ok)return json({error:'label_unavailable'},409);
        return new Response(file.body,{headers:{...corsHeaders,'Content-Type':'application/pdf',
          'Content-Disposition':'attachment; filename="Etiquetas-Mercado-Livre.pdf"'}});
      }
      if(orders.length!==1)return json({error:'select_one_order'},400);
      const order=orders[0],invoice=await invoiceFor(order.external_order_id);
      if(action==='document'){
        if(!invoice||invoice.status!=='authorized')return json({error:'invoice_not_authorized'},409);
        const kind=body.kind==='xml'?'xml':body.kind==='danfe'?'danfe':null;
        const path=kind?invoiceDocumentPath(invoice,seller,kind):null;
        if(!path)return json({error:'document_unavailable'},404);
        const file=await api(path);if(!file.ok)return json({error:'document_unavailable'},502);
        return new Response(file.body,{headers:{...corsHeaders,'Content-Type':kind==='xml'?'application/xml':'application/pdf',
          'Content-Disposition':`attachment; filename="NF-${order.external_order_id}.${kind==='xml'?'xml':'pdf'}"`,
          'Cache-Control':'no-store'}});
      }
    }
    if(action==='status')return json({results:await mapInBatches(orders,5,async order=>{
      try{const invoice=await invoiceFor(order.external_order_id);
        return {orders:[order.external_order_id],invoice:invoice?safeInvoice(invoice):null};
      }catch(error){return {orders:[order.external_order_id],error:error instanceof InvoiceLookupError&&error.status===403
        ?'Acesso à NF-e negado pelo Mercado Livre (HTTP 403).':'Não foi possível consultar a NF-e.'}}
    })});
    const remoteOrders=await mapInBatches(orders,5,async order=>{
      const response=await api('/orders/'+order.external_order_id);if(!response.ok)throw Error('order_lookup_failed');
      const value=await response.json() as RemoteOrder;
      if(String(value.id)!==order.external_order_id||String(value.seller?.id)!==seller)throw Error('order_ownership');
      return {id:order.external_order_id,pack_id:value.pack_id,status:value.status,localStatus:order.status};
    });
    const packIds=[...new Set(remoteOrders.map(o=>o.pack_id).filter((id):id is number=>Number.isSafeInteger(id)&&Number(id)>0))];
    const packs=new Map<number,string[]>();
    for(const pack of packIds){
      const response=await api('/packs/'+pack);if(!response.ok)throw Error('pack_lookup_failed');
      const value=await response.json() as {orders?:Array<{id:number}>};
      packs.set(pack,(value.orders??[]).map(o=>String(o.id)));
    }
    const groups=invoiceGroups(remoteOrders,packs);
    async function processGroup(group:typeof groups[number]){
      const existing=await mapInBatches(group.ids,5,invoiceFor);
      const invoiceState=existingInvoiceState(existing);
      if(invoiceState==='partial')return {orders:group.ids,error:'NF-e encontrada apenas em parte do carrinho. Confira as notas no Mercado Livre.'};
      if(invoiceState==='divergent')return {orders:group.ids,error:'Notas divergentes no carrinho. Confira as notas no Mercado Livre.'};
      if(invoiceState==='complete')return {orders:group.ids,invoice:safeInvoice(existing[0]!),source:'existing'};
      if(!group.complete)return {orders:group.ids,error:'Selecione todos os pedidos do mesmo carrinho para emitir uma única NF-e.'};
      if(group.ids.some(id=>{const value=remoteOrders.find(o=>o.id===id);return value?.status!=='paid'||value.localStatus!=='paid'})){
        return {orders:group.ids,error:'Pedido ainda não está pago.'};
      }
      const [reserved]=await db`insert into ml_private.invoice_attempts(org,account,group_key,order_ids,status)
        values(${org},${account},${group.key},${db.json(group.ids)},'started')
        on conflict(org,account,group_key) do update set status='started',updated_at=now(),error_code=null
          where ml_private.invoice_attempts.status='rejected' returning status`;
      if(!reserved)return {orders:group.ids,error:'Emissão anterior em análise. Confira a nota no Mercado Livre.'};
      try{
        const response=await api(`/users/${seller}/invoices/orders`,'POST',{orders:group.ids.map(Number)});
        if(!response.ok){
          const code=String(response.status);
          await db`update ml_private.invoice_attempts set status=${response.status>=400&&response.status<500?'rejected':'review'},
            error_code=${code},updated_at=now() where org=${org} and account=${account} and group_key=${group.key}`;
          return {orders:group.ids,error:response.status===403
            ?'Mercado Livre negou acesso à emissão fiscal (HTTP 403). Confira a autorização da aplicação.'
            :response.status===401?'Autorização expirada no Mercado Livre. Reconecte a conta.'
            :response.status>=400&&response.status<500
            ?`Mercado Livre recusou a emissão (HTTP ${code}). Confira os dados fiscais.`
            :'Resposta incerta. Confira a nota no Mercado Livre antes de tentar novamente.'};
        }
        const invoice=await response.json() as Invoice;
        await db`update ml_private.invoice_attempts set status='confirmed',invoice_id=${String(invoice.id??'')},updated_at=now()
          where org=${org} and account=${account} and group_key=${group.key}`;
        return {orders:group.ids,invoice:safeInvoice(invoice),source:'created'};
      }catch{
        await db`update ml_private.invoice_attempts set status='review',updated_at=now()
          where org=${org} and account=${account} and group_key=${group.key}`;
        return {orders:group.ids,error:'Resposta incerta. Confira a nota no Mercado Livre antes de tentar novamente.'};
      }
    }
    const results=await mapInBatches(groups,3,processGroup);
    return json({results});
  }catch(error){
    if(error instanceof InvoiceLookupError)return json({error:error.status===403?'invoice_access_denied':
      error.status===401?'reconnect_required':'invoice_lookup_failed',provider_status:error.status},
      error.status===403?403:error.status===401?409:502);
    return json({error:'invoice_service_unavailable'},503);
  }finally{await db.end()}
});
