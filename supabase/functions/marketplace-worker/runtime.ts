import {
  config,
  type Database,
  database,
  encryption,
  type Vault,
} from '../_shared/integrations/ml-server.ts';
import { json, providerError } from '../_shared/integrations/helpers.ts';
import { rotate } from '../mercado-livre-oauth/index.ts';
import { rotationStore } from '../mercado-livre-oauth/store.ts';
import { provider } from './providers/mercado-livre.ts';
import { claimReconciliationJob, dispatchInventoryOutbox, finishReconciliationJob, guardSyncStockWrite, imports,
  startReconciliationJob, type Scope } from './persistence.ts';
import { dispatch, importOrderRange, safeInboxError } from './index.ts';
import type { ListingCommand } from '../_shared/integrations/provider-contract.ts';
import { processMercadoPago } from './mercado-pago-runtime.ts';
import { classifySyncError, computeRetryDelay, executeConvergentWrite } from './sync-runtime.ts';
import { processShopee, type ShopeeSettings } from './shopee-runtime.ts';
import { loadProviderConfiguration } from '../_shared/integrations/provider-config.ts';
import { authorizeWorker } from './worker-auth.ts';
import { resolveMercadoLivreStockTarget } from './ml-stock-target.ts';

type MlRuntime={vault:Vault;settings:ReturnType<typeof config>};
type ProviderResolvers={ml?:(org:string)=>Promise<MlRuntime>;shopee?:(org:string)=>Promise<{vault:Vault;settings:ShopeeSettings}>};
async function mlRuntime(org:string,vault:Vault|null,settings:ReturnType<typeof config>|null,resolver?:ProviderResolvers['ml']){
  if(resolver)return resolver(org);if(vault&&settings)return{vault,settings};throw Error('provider_unavailable')}

async function workReconciliation(db:Database,vault:Vault|null,settings:ReturnType<typeof config>|null,http:typeof fetch,worker:string,
 resolver?:ProviderResolvers['ml']){
  const job=await claimReconciliationJob(db as never,worker);
  if(!job)return 'idle';
  if(!await startReconciliationJob(db as never,job.id,job.attempt,worker))return 'superseded';
  try{
    if(job.channel!=='ML')throw Error('provider_unavailable');
    const runtime=await mlRuntime(job.organization_id,vault,settings,resolver);
    const [initial]=await db`select seller,expires_at from ml_private.accounts where org=${job.organization_id}
      and account=${job.account_id}`;
    if(!initial)throw Error('reauthorization_required');
    if(+initial.expires_at<=Date.now()+60000)await rotate(runtime.settings,
      rotationStore(db,runtime.vault,job.organization_id,initial.seller),job.account_id,http);
    const [account]=await db`select m.*,p.listing_write_enabled,p.capabilities from ml_private.accounts m
      join public.marketplace_accounts p on(p.organization_id,p.channel,p.id)=(m.org,'ML',m.account)
      where m.org=${job.organization_id} and m.account=${job.account_id} and not m.recovery
        and p.status='connected' and p.capabilities ? 'stock.write'`;
    if(!account)throw Error('reauthorization_required');
    const token=(await runtime.vault.open(account.cipher,job.organization_id+'/'+job.account_id)).access_token;
    const api=provider({token,seller:account.seller,stockEnabled:account.stock_enabled,
      listingEnabled:account.listing_write_enabled,capabilities:account.capabilities},http);
    const snapshot=await api.item(job.external_listing_id),variants=snapshot.variations??[],
      providerProduct=job.external_variation_id
        ?variants.find((item:{id:number})=>String(item.id)===job.external_variation_id)?.user_product_id
        :snapshot.user_product_id;
    const target=providerProduct
      ?await resolveMercadoLivreStockTarget(db as never,job)
      :{variation:job.external_variation_id};
    if(providerProduct&&target.product!==providerProduct)throw Error('invalid_location');
    if(job.job_kind==='reconcile'){
      const observed=providerProduct
        ?Number((await api.warehouseLocations(job.external_listing_id,job.external_variation_id||undefined)).locations
          .find(location=>location.type==='seller_warehouse'&&location.store===target.store&&location.node===target.node)?.quantity)
        :job.external_variation_id
          ?Number(variants.find((item:{id:number})=>String(item.id)===job.external_variation_id)?.available_quantity)
          :Number(snapshot.available_quantity);
      if(!Number.isSafeInteger(observed)||observed<0)throw Error('invalid_quantity');
      const sourceTime=Date.parse(job.payload?.source_created_at??'');
      const externalTime=Date.parse(snapshot.last_updated??'');
      if(observed!==job.desired_quantity&&Number.isFinite(externalTime)&&Number.isFinite(sourceTime)&&externalTime>sourceTime){
        await finishReconciliationJob(db as never,job.id,job.attempt,worker,{outcome:'conflict',code:'newer_external',
          message:'O marketplace possui uma alteração externa mais recente.',providerVersion:snapshot.last_updated,
          observedQuantity:observed});
        return 'conflict';
      }
      if(observed===job.desired_quantity){
        await finishReconciliationJob(db as never,job.id,job.attempt,worker,{outcome:'confirmed',
          providerVersion:snapshot.last_updated,observedQuantity:observed});
        return 'done';
      }
    }
    const outcome=await executeConvergentWrite(job,
      (_job,phase,writtenVersion)=>guardSyncStockWrite(db as never,job.id,job.attempt,worker,phase,writtenVersion),
      async(_job,prepared)=>{
        await api.stock(job.external_listing_id,target,async()=>prepared.desiredQuantity);
        return {providerVersion:String(prepared.sourceVersion),observedQuantity:prepared.desiredQuantity};
      },
      async(_job,result)=>{await finishReconciliationJob(db as never,job.id,job.attempt,worker,result)});
    return outcome==='confirmed'?'done':'superseded';
  }catch(error){
    const value=error as {status?:number;retryAfter?:number;message?:string};
    const classified=classifySyncError(value);
    const retryAfterSeconds=classified.outcome==='retry'
      ?Math.ceil(computeRetryDelay(job.attempt,classified.retryAfter)/1000):undefined;
    await finishReconciliationJob(db as never,job.id,job.attempt,worker,{...classified,
      message:value.message,retryAfterSeconds});
    return classified.outcome==='retry'?'retry':'failed';
  }
}

export async function work(
  db: Database,
  vault: Vault|null,
  settings: ReturnType<typeof config>|null,
  http: typeof fetch,
  mercadoPago?: { vault: Vault; config: { clientId: string; clientSecret: string } },
  shopee?:{vault:Vault;settings:ShopeeSettings},
  resolvers?:ProviderResolvers,
) {
  const worker = crypto.randomUUID();
  await dispatchInventoryOutbox(db as never,worker);
  const [command] = await db`select * from public.claim_listing_command(${worker},'ML')`;
  if(command){
    try{
      const {organization_id:org,account_id:account}=command;
      const runtime=await mlRuntime(org,vault,settings,resolvers?.ml);
      const [initial]=await db`select seller,expires_at from ml_private.accounts where org=${org} and account=${account}`;
      if(!initial)throw Error('reauthorization_required');
      if(+initial.expires_at<=Date.now()+60000)await rotate(runtime.settings,rotationStore(db,runtime.vault,org,initial.seller),account,http);
      await db.begin(async sql=>{
        const [locked]=await sql`select c.* from listing_commands c where c.id=${command.id}
          and c.status='processing' and c.worker_id=${worker} and c.lease_expires_at>now() for update`;
        if(!locked)throw Error('lease_expired');
        const [a]=await sql`select m.*,p.listing_write_enabled,p.capabilities from ml_private.accounts m
          join marketplace_accounts p on (p.organization_id,p.id,p.channel)=(m.org,m.account,'ML')
          where m.org=${org} and m.account=${account} and not m.recovery
            and p.status='connected' and p.listing_write_enabled
            and p.capabilities ? ${locked.kind==='price'?'price.write':'listing.edit'}
            and (${locked.kind!=='edit'||locked.payload.price_minor==null} or p.capabilities ? 'price.write') for update`;
        if(!a)throw Error('reauthorization_required');
        const token=(await runtime.vault.open(a.cipher,org+'/'+account)).access_token;
        const api=provider({token,seller:a.seller,stockEnabled:a.stock_enabled,listingEnabled:a.listing_write_enabled,
          capabilities:a.capabilities},http);
        const listingCommand:ListingCommand=locked.kind==='price'
          ?{kind:'price',listingId:locked.external_listing_id,variationId:locked.external_variation_id??'',
            priceMinor:Math.round(Number(locked.payload.price)*100),idempotencyKey:locked.idempotency_key}
          :locked.kind==='status'?{kind:'status',listingId:locked.external_listing_id,status:locked.payload.status,
            idempotencyKey:locked.idempotency_key}
          :{kind:'edit',listingId:locked.external_listing_id,title:String(locked.payload.title),
            description:String(locked.payload.description??''),attributes:Object.fromEntries(Object.entries(locked.payload.attributes??{})
              .map(([key,value])=>[key,String(value)])),idempotencyKey:locked.idempotency_key};
        await api.execute(listingCommand);const item=await api.listing(locked.external_listing_id);
        await imports(sql,{...a,channel:'ML',providerLabel:'Mercado Livre'} as Scope).item(item);
        await sql`update listing_commands set status='confirmed',completed_at=now(),worker_id=null,lease_expires_at=null,error_message=null where id=${locked.id}`;
      });
      return 'done';
    }catch(error){
      const {status,retryAfter,message}=error as {status?:number;retryAfter?:number;message?:string};
      const retry=command.attempt<10&&(status?providerError(status).retryable:
        !['ownership','writes_disabled','reauthorization_required','invalid_price','invalid_status','invalid_edit'].includes(message??''));
      await db.begin(async sql=>{
        await sql`update listing_commands set status=${retry?'retryable':'dead_letter'},worker_id=null,lease_expires_at=null,
          error_message=${message??'provider_error'},completed_at=${retry?null:new Date()} where id=${command.id} and worker_id=${worker}`;
        if(retry)await sql`update listing_commands set status='queued',available_at=now()+${retryAfter??0}*interval '1 second' where id=${command.id}`;
      });
      return retry?'retry':'failed';
    }
  }
  if(shopee||resolvers?.shopee){const outcome=await processShopee(db,shopee?.vault??null,shopee?.settings??null,http,worker,resolvers?.shopee);
    if(outcome!=='idle')return outcome}
  const reconciliation=await workReconciliation(db,vault,settings,http,worker,resolvers?.ml);
  if(reconciliation!=='idle')return reconciliation;
  if (mercadoPago) {
    const outcome = await processMercadoPago(db, mercadoPago.vault, mercadoPago.config, http);
    if (outcome !== 'idle') return outcome;
  }
  const [job] = await db`select * from ml_private.claim_jobs(${worker},1,'ML')`;
  if (!job) return 'idle';
  try {
    const [event] =
      await db`select organization_id org,account_id account,event_key from webhook_inbox where id=${job.event_id} and channel='ML'`;
    if (!event) throw Error('unknown_provider');
    const { org, account } = event;
    const runtime=await mlRuntime(org,vault,settings,resolvers?.ml);
    const [initial] =
      await db`select seller,expires_at from ml_private.accounts where org=${org} and account=${account}`;
    if (+initial.expires_at <= Date.now() + 60000) {
      await rotate(runtime.settings, rotationStore(db, runtime.vault, org, initial.seller), account, http);
    }
    await db.begin(async (sql) => {
      const [lease] =
        await sql`select 1 from sync_jobs where id=${job.id} and attempt=${job.attempt} and worker_id=${worker}
        and available_at>clock_timestamp() for update`;
      if (!lease) throw Error('lease_expired');
      const [a] = await sql`select m.*,p.capabilities from ml_private.accounts m join marketplace_accounts p
        on(p.organization_id,p.channel,p.id)=(m.org,'ML',m.account)
        where m.org=${org} and m.account=${account} and not m.recovery for update of m`;
      if (!a) throw Error('reauthorization_required');
      const token = (await runtime.vault.open(a.cipher, org + '/' + account)).access_token;
      const api = provider({ token, seller: a.seller, stockEnabled: a.stock_enabled, listingEnabled: false,
        capabilities:a.capabilities }, http);
      const writer=imports(sql,{...a,channel:'ML',providerLabel:'Mercado Livre'} as Scope);
      const jobData = JSON.parse(event.event_key);
      const [topic, id, target] = jobData;
      if (topic === 'catalog') {
        let cursor:string|null='';do{const page=await api.catalog(cursor);for(const item of page.items)await writer.item(item);cursor=page.cursor}while(cursor);
      } else if (topic === 'identity') {
        await api.identity();
      } else if (topic === 'orders_scan') {
        await importOrderRange(api, writer, Number(id), Number(target));
      } else if (topic === 'stock') {
        await api.stock(id, target, async () => {
          if (target.product) {
            const [location] = await sql`select w.warehouse,m.variation_id,coalesce(b.available,0) available
              from ml_private.locations w join listing_mappings m on m.organization_id=w.org and m.account_id=w.account
              left join stock_balances b on b.organization_id=w.org and b.variation_id=m.variation_id and b.warehouse_id=w.warehouse
              where w.org=${org} and w.account=${account} and w.store=${target.store} and w.node=${target.node}
              and m.channel='ML' and m.external_listing_id=${id} and m.external_variation_id=${
              target.variation ?? ''
            }`;
            if (!location) throw Error('unmapped_location');
            return Number(location.available);
          }
          const [row] =
            await sql`select available from listing_stock where organization_id=${org} and channel='ML'
            and account_id=${account} and external_listing_id=${id} and external_variation_id=${
              target.variation ?? ''
            }`;
          if (row?.available == null) throw Error('unmapped_line');
          return Number(row.available);
        });
      } else await dispatch(jobData, api, writer);
      const [finished] = await sql`select finish_sync_job(${job.id},${job.attempt},${worker},'done') ok`;
      if (!finished.ok) throw Error('lease_expired');
    });
    return 'done';
  } catch (error) {
    const { status, retryAfter, message } = error as {
      status?: number;
      retryAfter?: number;
      message?: string;
    };
    const retry = job.attempt < 10 &&
      (status
        ? providerError(status).retryable
        : !['ownership', 'unmapped_location', 'writes_disabled', 'reauthorization_required'].includes(
          message ?? '',
        ));
    const outcome = retry ? 'retry' : 'failed';
    const diagnostic = safeInboxError(error as { status?: unknown });
    await db.begin(async (sql) => {
      const [finished] = await sql`select finish_sync_job(${job.id},${job.attempt},${worker},${outcome}) ok`;
      if (finished.ok) await sql`update sync_jobs set last_error_code=${diagnostic.code},
        last_error_message=${diagnostic.message} where id=${job.id}`;
      if (finished.ok && retry) {
        await sql`update sync_jobs set available_at=greatest(available_at,now()+${
          retryAfter ?? 0
        }*interval '1 second')
        +random()*interval '1 second' where id=${job.id}`;
      }
    });
    return outcome;
  }
}
export function serveWorker() {
  Deno.serve(async (request) => {
    const key=Deno.env.get('ML_WORKER_KEY');
    const candidate=request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]??'';
    if (request.method !== 'POST') {
      return json({}, 403);
    }
    const db=database();
    try {
      if(!await authorizeWorker(db as unknown as Parameters<typeof authorizeWorker>[0],key,candidate))return json({},403);
      const mlKey=Deno.env.get('ML_ENCRYPTION_KEY'),mlClient=Deno.env.get('ML_CLIENT_ID'),
        mlSecret=Deno.env.get('ML_CLIENT_SECRET'),mlRedirect=Deno.env.get('ML_REDIRECT_URI');
      const fallbackMl=mlKey&&mlClient&&mlSecret&&mlRedirect?{vault:encryption(mlKey),
        settings:{clientId:mlClient,clientSecret:mlSecret,redirect:mlRedirect}}:null;
      const mpClientId=Deno.env.get('MP_CLIENT_ID'),mpClientSecret=Deno.env.get('MP_CLIENT_SECRET'),mpKey=Deno.env.get('MP_ENCRYPTION_KEY');
      const mercadoPago=mpClientId&&mpClientSecret&&mpKey?{
        vault:encryption(mpKey),config:{clientId:mpClientId,clientSecret:mpClientSecret},
      }:undefined;
      const shopeeKey=Deno.env.get('SHOPEE_ENCRYPTION_KEY'),partnerKey=Deno.env.get('SHOPEE_PARTNER_KEY'),host=Deno.env.get('SHOPEE_API_HOST'),
        partnerId=Deno.env.get('SHOPEE_PARTNER_ID'),redirect=Deno.env.get('SHOPEE_REDIRECT_URI'),verifiedAt=Deno.env.get('SHOPEE_CONTRACT_VERIFIED_AT');
      const shopee=shopeeKey&&partnerKey&&host&&partnerId&&redirect&&verifiedAt?{vault:encryption(shopeeKey),settings:{partnerKey,
        contract:{verifiedAt,host,partnerId,redirect,scopes:(Deno.env.get('SHOPEE_SCOPES')??'shop').split(','),contractVersion:'v2',country:'BR'}}}:undefined;
      const mlResolver=async(org:string)=>{const stored=await loadProviderConfiguration(db,org,'ML');
        if(stored?.clientId&&stored.clientSecret)return{vault:encryption(stored.encryptionKey),
          settings:{clientId:stored.clientId,clientSecret:stored.clientSecret,redirect:stored.redirect}};
        if(fallbackMl)return fallbackMl;throw Error('provider_unavailable')};
      const shopeeResolver=async(org:string)=>{const stored=await loadProviderConfiguration(db,org,'Shopee');
        if(!stored?.partnerId||!stored.partnerKey||!stored.host||!stored.verifiedAt||!stored.approved)throw Error('provider_unavailable');
        return{vault:encryption(stored.encryptionKey),settings:{partnerKey:stored.partnerKey,contract:{verifiedAt:stored.verifiedAt,
          host:stored.host,partnerId:stored.partnerId,redirect:stored.redirect,scopes:stored.scopes??['shop'],contractVersion:'v2',country:'BR'}}}};
      return json({ status: await work(db, fallbackMl?.vault??null, fallbackMl?.settings??null, fetch, mercadoPago,shopee,
        {ml:mlResolver,shopee:shopeeResolver}) });
    } catch {
      return json({}, 503);
    } finally {
      await db.end();
    }
  });
}
