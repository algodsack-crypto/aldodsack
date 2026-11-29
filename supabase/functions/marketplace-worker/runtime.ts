import {
  config,
  type Database,
  database,
  encryption,
  required,
  type Vault,
} from '../_shared/integrations/ml-server.ts';
import { json, providerError } from '../_shared/integrations/helpers.ts';
import { rotate } from '../mercado-livre-oauth/index.ts';
import { rotationStore } from '../mercado-livre-oauth/store.ts';
import { provider } from './providers/mercado-livre.ts';
import { imports, type Scope } from './persistence.ts';
import { dispatch } from './index.ts';

export async function work(
  db: Database,
  vault: Vault,
  settings: ReturnType<typeof config>,
  http: typeof fetch,
) {
  const worker = crypto.randomUUID();
  const [command] = await db`select * from public.claim_listing_command(${worker},'ML')`;
  if(command){
    try{
      const {organization_id:org,account_id:account}=command;
      const [initial]=await db`select seller,expires_at from ml_private.accounts where org=${org} and account=${account}`;
      if(!initial)throw Error('reauthorization_required');
      if(+initial.expires_at<=Date.now()+60000)await rotate(settings,rotationStore(db,vault,org,initial.seller),account,http);
      await db.begin(async sql=>{
        const [locked]=await sql`select c.* from listing_commands c where c.id=${command.id}
          and c.status='running' and c.worker_id=${worker} and c.lease_expires_at>now() for update`;
        if(!locked)throw Error('lease_expired');
        const [a]=await sql`select m.*,p.listing_write_enabled from ml_private.accounts m
          join marketplace_accounts p on (p.organization_id,p.id,p.channel)=(m.org,m.account,'ML')
          where m.org=${org} and m.account=${account} and not m.recovery
            and p.status='connected' and p.listing_write_enabled for update`;
        if(!a)throw Error('reauthorization_required');
        const token=(await vault.open(a.cipher,org+'/'+account)).access_token;
        const api=provider({token,seller:a.seller,stockEnabled:a.stock_enabled,listingEnabled:a.listing_write_enabled},http);
        const item=locked.kind==='price'
          ? await api.price(locked.external_listing_id,Number(locked.payload.price))
          : await api.status(locked.external_listing_id,locked.payload.status);
        await imports(sql,a as Scope).item(item);
        await sql`update listing_commands set status='done',completed_at=now(),worker_id=null,lease_expires_at=null,error_message=null where id=${locked.id}`;
      });
      return 'done';
    }catch(error){
      const {status,retryAfter,message}=error as {status?:number;retryAfter?:number;message?:string};
      const retry=command.attempt<10&&(status?providerError(status).retryable:
        !['ownership','writes_disabled','reauthorization_required','invalid_price','invalid_status'].includes(message??''));
      await db`update listing_commands set status=${retry?'queued':'failed'},worker_id=null,lease_expires_at=null,
        error_message=${message??'provider_error'},available_at=now()+${retryAfter??0}*interval '1 second',
        completed_at=${retry?null:new Date()} where id=${command.id} and worker_id=${worker}`;
      return retry?'retry':'failed';
    }
  }
  const [job] = await db`select * from ml_private.claim_jobs(${worker},1,'ML')`;
  if (!job) return 'idle';
  try {
    const [event] =
      await db`select organization_id org,account_id account,event_key from webhook_inbox where id=${job.event_id} and channel='ML'`;
    if (!event) throw Error('unknown_provider');
    const { org, account } = event;
    const [initial] =
      await db`select seller,expires_at from ml_private.accounts where org=${org} and account=${account}`;
    if (+initial.expires_at <= Date.now() + 60000) {
      await rotate(settings, rotationStore(db, vault, org, initial.seller), account, http);
    }
    await db.begin(async (sql) => {
      const [lease] =
        await sql`select 1 from sync_jobs where id=${job.id} and attempt=${job.attempt} and worker_id=${worker}
        and available_at>clock_timestamp() for update`;
      if (!lease) throw Error('lease_expired');
      const [a] =
        await sql`select * from ml_private.accounts where org=${org} and account=${account} and not recovery for update`;
      if (!a) throw Error('reauthorization_required');
      const token = (await vault.open(a.cipher, org + '/' + account)).access_token;
      const api = provider({ token, seller: a.seller, stockEnabled: a.stock_enabled, listingEnabled: false }, http);
      const writer = imports(sql, a as Scope);
      const jobData = JSON.parse(event.event_key);
      const [topic, id, target] = jobData;
      if (topic === 'catalog') {
        for await (const item of api.catalog()) await writer.item(item);
      } else if (topic === 'identity') {
        await api.identity();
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
    await db.begin(async (sql) => {
      const [finished] = await sql`select finish_sync_job(${job.id},${job.attempt},${worker},${outcome}) ok`;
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
    if(!key)return json({},503);
    if (request.method !== 'POST' || request.headers.get('authorization') !== 'Bearer ' + key) {
      return json({}, 403);
    }
    try {
      const db=database(),vault=encryption(required('ML_ENCRYPTION_KEY')),settings=config();
      return json({ status: await work(db, vault, settings, fetch) });
    } catch {
      return json({}, 503);
    }
  });
}
