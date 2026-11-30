import type postgres from 'npm:postgres@3.4.7';
import type { Database, Vault } from '../_shared/integrations/ml-server.ts';
import type { ListingCommand, NormalizedCatalogListing } from '../_shared/integrations/provider-contract.ts';
import { tokenLifecycle, type ShopeeContract, type ShopeeGrant } from '../shopee-oauth/index.ts';
import { provider } from './providers/shopee.ts';
import { executeConvergentWrite } from './sync-runtime.ts';
import { finishReconciliationJob, guardSyncStockWrite, imports, type Scope } from './persistence.ts';

export type ShopeeSettings={contract:ShopeeContract;partnerKey:string};
type ShopeeApi=ReturnType<typeof provider>;
type AccountRow={org:string;account:string;actor:string;warehouse:string|null;shop_id:number;cipher:string;expires_at:string|number|Date;
 approved:boolean;capabilities:import('../_shared/integrations/provider-contract.ts').ProviderCapability[];listing_write_enabled:boolean};
type SyncJob={id:string;attempt:number;job_kind:'stock_write'|'reconcile';organization_id:string;account_id:string;
 external_listing_id:string;external_variation_id:string;source_version:number;desired_quantity:number;idempotency_key:string};
type Guard={allowed:boolean;sourceVersion:number;desiredQuantity:number};
type SyncResult={outcome:'confirmed'|'conflict'|'retry'|'dead_letter'|'superseded';code?:string;message?:string;providerVersion?:string;
 observedQuantity?:number};
type ListingReservation={status:'pending'|'unknown'|'confirmed';externalId:string|null};
export type ListingStore={reserve(payloadHash:string):Promise<ListingReservation>;markUnknown():Promise<void>;confirm(id:string):Promise<void>};
export type RefreshStore={claim(lock:string):Promise<boolean>;complete(lock:string,grant:ShopeeGrant):Promise<boolean>;release(lock:string):Promise<void>};

const hash=async(value:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))),
 byte=>byte.toString(16).padStart(2,'0')).join('');

export function continuationKey(scanId:string,kind:'orders'|'returns',cursor:string){return JSON.stringify(['continuation',kind,scanId,cursor])}

export async function refreshShopeeGrant(store:RefreshStore,current:ShopeeGrant,refresh:(grant:ShopeeGrant)=>Promise<ShopeeGrant>){
 const lock=crypto.randomUUID();if(!await store.claim(lock))throw Error('refresh_in_progress');
 try{const next=await refresh(current);if(!await store.complete(lock,next))throw Error('refresh_superseded');return next}
 finally{await store.release(lock)}
}

async function loadAccount(db:Database,vault:Vault,settings:ShopeeSettings,org:string,id:string,http:typeof fetch){
 let[account]=await db<AccountRow[]>`select s.*,p.capabilities,p.listing_write_enabled from shopee_private.accounts s
  join marketplace_accounts p on(p.organization_id,p.channel,p.id)=(s.org,'Shopee',s.account)
  where s.org=${org}and s.account=${id}and s.approved and p.status='connected'`;
 if(!account)throw Error('reauthorization_required');let grant=await vault.open(account.cipher,org+'/'+id)as ShopeeGrant;
 if(new Date(account.expires_at).getTime()<=Date.now()+60000){const lifecycle=tokenLifecycle(settings.contract,settings.partnerKey,{save:async()=>{},remove:async()=>{}},http);
  grant=await refreshShopeeGrant({
   claim:async lock=>{const[row]=await db<{ok:boolean}[]>`select shopee_private.claim_refresh(${org},${id},${lock}) ok`;return row?.ok===true},
   complete:async(lock,next)=>{const cipher=await vault.seal(next,org+'/'+id);const[row]=await db<{ok:boolean}[]>`select shopee_private.complete_refresh(${org},${id},${lock},${cipher},${next.expiresAt}) ok`;return row?.ok===true},
   release:async lock=>{await db`select shopee_private.release_refresh(${org},${id},${lock})`}},grant,next=>lifecycle.refresh(next));
  [account]=await db<AccountRow[]>`select s.*,p.capabilities,p.listing_write_enabled from shopee_private.accounts s
   join marketplace_accounts p on(p.organization_id,p.channel,p.id)=(s.org,'Shopee',s.account)
   where s.org=${org}and s.account=${id}and s.approved and p.status='connected'`;if(!account)throw Error('reauthorization_required')}
 return{row:account,api:provider(settings.contract,{...grant,partnerKey:settings.partnerKey},{approved:account.approved,
  capabilities:account.capabilities,shopId:Number(account.shop_id)},http)}
}

type ReconcileJob=Pick<SyncJob,'id'|'job_kind'|'external_listing_id'|'external_variation_id'|'source_version'|'desired_quantity'|'idempotency_key'>;
export async function reconcileShopeeStock(job:ReconcileJob,
 api:Pick<ShopeeApi,'stockSnapshot'|'stock'>,
 guard:(job:ReconcileJob,phase:'before'|'after',version?:number)=>Promise<Guard>,finish:(result:SyncResult)=>Promise<void>){
 if(job.job_kind==='reconcile'){const prepared=await guard(job,'before');if(!prepared.allowed)return'superseded';
  const snapshot=await api.stockSnapshot(job.external_listing_id);const stock=snapshot.find(value=>value.variationId===job.external_variation_id);
  if(!stock||!Number.isSafeInteger(stock.available)||stock.available<0)throw Error('invalid_quantity');
  const current=await guard(job,'after',prepared.sourceVersion);if(!current.allowed)return'superseded';
  await finish(stock.available===prepared.desiredQuantity?{outcome:'confirmed',providerVersion:stock.providerVersion??String(prepared.sourceVersion),
   observedQuantity:stock.available}:{outcome:'conflict',code:'external_divergence',message:'Estoque externo diverge do estoque central.',
   providerVersion:stock.providerVersion??String(prepared.sourceVersion),observedQuantity:stock.available});return stock.available===prepared.desiredQuantity?'confirmed':'conflict'}
 return executeConvergentWrite(job,guard,async(_job,prepared)=>{await api.stock({item_id:Number(job.external_listing_id),
  stock_list:[{model_id:Number(job.external_variation_id||0),normal_stock:prepared.desiredQuantity}]},job.idempotency_key);
  const snapshot=await api.stockSnapshot(job.external_listing_id),stock=snapshot.find(value=>value.variationId===job.external_variation_id);
  if(!stock)throw Error('stock_unverified');return{providerVersion:stock.providerVersion??String(prepared.sourceVersion),observedQuantity:stock.available}},
  async(_job,result)=>finish(result));
}

function scope(row:AccountRow):Scope{return{org:row.org,account:row.account,actor:row.actor,warehouse:row.warehouse,
 channel:'Shopee',providerLabel:'Shopee'}}
function eventPayload(raw:string){const parsed:unknown=JSON.parse(raw);if(!Array.isArray(parsed)||parsed.length<2)throw Error('invalid_event');
 const data=parsed[3]&&typeof parsed[3]==='object'&&!Array.isArray(parsed[3])?parsed[3]as Record<string,unknown>:{};
 return{parts:parsed.map(String),data}}

export async function processShopee(db:Database,vault:Vault|null,settings:ShopeeSettings|null,http:typeof fetch,worker:string,
 resolve?:(org:string)=>Promise<{vault:Vault;settings:ShopeeSettings}>){
 const configured=async(org:string)=>resolve?resolve(org):vault&&settings?{vault,settings}:Promise.reject(Error('provider_unavailable'));
 const[job]=await db<SyncJob[]>`select * from shopee_private.claim_reconciliation(${worker},1)`;if(job){try{const runtime=await configured(job.organization_id);
  const{api}=await loadAccount(db,runtime.vault,runtime.settings,job.organization_id,job.account_id,http);
  return await reconcileShopeeStock(job,api,(_job,phase,version)=>guardSyncStockWrite(db as never,job.id,job.attempt,worker,phase,version),
   result=>finishReconciliationJob(db as never,job.id,job.attempt,worker,result).then(()=>{}))}
  catch(error){await finishReconciliationJob(db as never,job.id,job.attempt,worker,{outcome:'retry',message:(error as Error).message});return'retry'}}
 const[command]=await db<postgres.Row[]>`select * from claim_listing_command(${worker},'Shopee')`;if(command){try{const runtime=await configured(String(command.organization_id));
  const{api}=await loadAccount(db,runtime.vault,runtime.settings,String(command.organization_id),String(command.account_id),http);
  const listingCommand:ListingCommand=command.kind==='create'?{kind:'create',listingId:'',payload:command.payload as Record<string,unknown>,
   idempotencyKey:String(command.idempotency_key)}:command.kind==='price'?{kind:'price',listingId:String(command.external_listing_id),variationId:String(command.external_variation_id??''),
   priceMinor:Number((command.payload as Record<string,unknown>).price_minor),idempotencyKey:String(command.idempotency_key)}:
   command.kind==='status'?{kind:'status',listingId:String(command.external_listing_id),status:(command.payload as{status:'active'|'paused'}).status,
    idempotencyKey:String(command.idempotency_key)}:{kind:'edit',listingId:String(command.external_listing_id),
    title:String((command.payload as Record<string,unknown>).title),description:String((command.payload as Record<string,unknown>).description??''),
    attributes:Object.fromEntries(Object.entries((command.payload as{attributes?:Record<string,unknown>}).attributes??{}).map(([key,value])=>[key,String(value)])),
    idempotencyKey:String(command.idempotency_key)};
  const created=await executeShopeeListingCommand(shopeeListingStore(db,String(command.organization_id),String(command.account_id),String(command.idempotency_key)),api,listingCommand);
  await db`update listing_commands set status='confirmed',external_listing_id=${created?.id??String(command.external_listing_id)},
   completed_at=now(),worker_id=null,lease_expires_at=null where id=${command.id}`;return'done'}
  catch(error){await db.begin(async sql=>{const retry=Number(command.attempt)<10;
   await sql`update listing_commands set status=${retry?'retryable':'dead_letter'},worker_id=null,lease_expires_at=null,
    error_message=${(error as Error).message},completed_at=${retry?null:new Date()}where id=${command.id}`;
   if(retry)await sql`update listing_commands set status='queued',available_at=now() where id=${command.id}`});return Number(command.attempt)<10?'retry':'failed'}}
 const[inbox]=await db<postgres.Row[]>`select * from ml_private.claim_jobs(${worker},1,'Shopee')`;if(!inbox)return'idle';try{
  const[event]=await db<postgres.Row[]>`select organization_id org,account_id account,event_key from webhook_inbox where id=${inbox.event_id}`;
  if(!event)throw Error('invalid_event');const runtime=await configured(String(event.org));
  const{row,api}=await loadAccount(db,runtime.vault,runtime.settings,String(event.org),String(event.account),http);
  const parsed=eventPayload(String(event.event_key)),continuation=parsed.parts[0]==='continuation';const scanId=continuation?parsed.parts[2]:String(inbox.event_id);
  if(continuation){const[current]=await db<{scan_id:string;cursor:string|null}[]>`select scan_id,cursor from shopee_private.provider_cursors
    where org=${row.org}and account=${row.account}and kind=${parsed.parts[1]}`;
    if(!current||current.scan_id!==scanId||current.cursor!==parsed.parts[3]){const[done]=await db<{ok:boolean}[]>`select finish_sync_job(${inbox.id},${inbox.attempt},${worker},'done')ok`;
      if(!done?.ok)throw Error('lease_expired');return'done'}}
  const writer=imports(db as unknown as postgres.TransactionSql,scope(row));const now=Math.floor(Date.now()/1000);
  if(parsed.data.order_sn||parsed.data.ordersn||continuation&&parsed.parts[1]==='orders'){
   const cursor=continuation?parsed.parts[3]:'';const page=await api.orders({timeFrom:now-1296000,timeTo:now,cursor});
   await db.begin(async sql=>{const scoped=imports(sql,scope(row));for(const order of page.items){await scoped.order(order);if(order.shipment)await scoped.shipment(order.id,order.shipment)}
    if(page.cursor){await sql`insert into shopee_private.provider_cursors(org,account,kind,scan_id,cursor)values(${row.org},${row.account},'orders',${scanId},${page.cursor})
      on conflict(org,account,kind)do update set scan_id=excluded.scan_id,cursor=excluded.cursor,updated_at=now()`;
      await sql`select record_integration_event(${row.org},'Shopee',${row.account},${continuationKey(scanId,'orders',page.cursor)})`}
    else await sql`delete from shopee_private.provider_cursors where org=${row.org}and account=${row.account}and kind='orders'`})}
  if(parsed.data.item_id){const item=await api.listing(String(parsed.data.item_id));await writer.item({...item,updatedAt:item.updatedAt??new Date().toISOString()})}
  if(parsed.data.return_sn||continuation&&parsed.parts[1]==='returns'){const cursor=continuation?parsed.parts[3]:'1';const page=await api.returns({pageNo:Number(cursor),pageSize:100});
   await db.begin(async sql=>{const scoped=imports(sql,scope(row));for(const returned of page.items)await scoped.returnRecord(returned);
    if(page.cursor){await sql`insert into shopee_private.provider_cursors(org,account,kind,scan_id,cursor)values(${row.org},${row.account},'returns',${scanId},${page.cursor})
      on conflict(org,account,kind)do update set scan_id=excluded.scan_id,cursor=excluded.cursor,updated_at=now()`;
      await sql`select record_integration_event(${row.org},'Shopee',${row.account},${continuationKey(scanId,'returns',page.cursor)})`}
    else await sql`delete from shopee_private.provider_cursors where org=${row.org}and account=${row.account}and kind='returns'`})}
  const[done]=await db<{ok:boolean}[]>`select finish_sync_job(${inbox.id},${inbox.attempt},${worker},'done')ok`;if(!done?.ok)throw Error('lease_expired');return'done'}
 catch{await db`select finish_sync_job(${inbox.id},${inbox.attempt},${worker},'retry')`;return'retry'}
}

export function shopeeListingStore(db:Database,org:string,account:string,key:string):ListingStore{return{
 reserve:async payloadHash=>{await db`select shopee_private.reserve_listing(${org},${account},${key},${payloadHash})`;
  const[row]=await db<{status:ListingReservation['status'];external_id:string|null}[]>`select status,external_id from shopee_private.listing_idempotency
   where org=${org}and account=${account}and idempotency_key=${key}`;if(!row)throw Error('reservation_missing');return{status:row.status,externalId:row.external_id}},
 markUnknown:async()=>{await db`select shopee_private.mark_listing_unknown(${org},${account},${key})`},
 confirm:async id=>{await db`select shopee_private.confirm_listing(${org},${account},${key},${id})`}}}
export async function createShopeeListingWithStore(store:ListingStore,api:Pick<ShopeeApi,'createListing'|'catalog'|'listing'>,
 payload:Record<string,unknown>,key:string){const merchantSku='merchant-'+key.replace(/[^A-Za-z0-9_-]/g,'').slice(0,40);
 const body={...payload,item_sku:merchantSku};const reservation=await store.reserve(await hash(body));if(reservation.externalId)return api.listing(reservation.externalId);
 async function recover():Promise<NormalizedCatalogListing|null>{let cursor:string|null='';do{const page=await api.catalog(cursor??'');for(const summary of page.items){
    const listing=await api.listing(summary.id);if(listing.merchantSku===merchantSku)return listing}cursor=page.cursor}while(cursor);return null}
 const existing=await recover();if(existing){await store.confirm(existing.id);return existing}if(reservation.status==='unknown')throw Error('outcome_unknown');
 await store.markUnknown();try{const result=await api.createListing(body,key),external=String(result.item_id);if(!/^\d+$/.test(external))throw Error('invalid_provider_payload');
  await store.confirm(external);return api.listing(external)}catch{const recovered=await recover();if(recovered){await store.confirm(recovered.id);return recovered}throw Error('outcome_unknown')}
}
export function executeShopeeListingCommand(store:ListingStore,api:Pick<ShopeeApi,'execute'|'createListing'|'catalog'|'listing'>,
 command:ListingCommand){return command.kind==='create'?createShopeeListingWithStore(store,api,command.payload,command.idempotencyKey):api.execute(command)}
export function createShopeeListing(db:Database,api:Pick<ShopeeApi,'createListing'|'catalog'|'listing'>,org:string,account:string,
 payload:Record<string,unknown>,key:string){return createShopeeListingWithStore(shopeeListingStore(db,org,account,key),api,payload,key)}
