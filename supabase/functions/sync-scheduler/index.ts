import { json } from '../_shared/integrations/helpers.ts';

async function rpc(url:string,key:string,name:string,body:Record<string,unknown>,http:typeof fetch){
  const response=await http(`${url}/rest/v1/rpc/${name}`,{method:'POST',headers:{apikey:key,
    authorization:`Bearer ${key}`,'content-type':'application/json'},body:JSON.stringify(body)});
  if(!response.ok){
    const failure=await response.json().catch(()=>({})) as {message?:string};
    throw Error(`scheduler_${name}_${response.status}${failure.message?`:${failure.message}`:''}`);
  }
  return response.json();
}

export async function runSchedule(env:{url:string;serviceKey:string;workerKey?:string},http:typeof fetch=fetch){
    await rpc(env.url,env.serviceKey,'dispatch_inventory_outbox',{worker_id:`scheduler-${crypto.randomUUID()}`,limit:100},http);
    const catalogScans=await rpc(env.url,env.serviceKey,'schedule_marketplace_catalog_scans',{
      minimum_age_minutes:15,limit:10,
    },http);
    const reconciliation=await rpc(env.url,env.serviceKey,'schedule_sync_reconciliation',{limit:100},http);
    await rpc(env.url,env.serviceKey,'purge_sync_history',{limit:1000},http);
    if(!env.workerKey)return {catalogScans,reconciliation,processed:0,providerWorkerConfigured:false};
    let processed=0;
    for(;processed<50;processed++){
      const response=await http(`${env.url}/functions/v1/marketplace-worker`,{method:'POST',
        headers:{authorization:`Bearer ${env.workerKey}`}});
      if(!response.ok)throw Error(`scheduler_worker_${response.status}`);
      const result=await response.json() as {status?:string};
      if(result.status==='idle')break;
    }
    return {catalogScans,reconciliation,processed};
}

export async function installSchedule(env:{url:string;serviceKey:string;schedulerKey:string},http:typeof fetch=fetch){
  return rpc(env.url,env.serviceKey,'configure_sync_scheduler',{
    project_url:env.url,scheduler_key:env.schedulerKey,
  },http) as Promise<{installed:boolean;job_name:string;missing:string[]}>;
}

export async function authorizeSchedule(env:{url:string;serviceKey:string;schedulerKey?:string},candidate:string,
  http:typeof fetch=fetch){
  if(!/^[a-f0-9]{64}$/.test(candidate))return false;
  if(candidate===env.schedulerKey)return true;
  return rpc(env.url,env.serviceKey,'authorize_sync_scheduler_key',{candidate},http) as Promise<boolean>;
}

export async function healthSchedule(env:{url:string;serviceKey:string},candidate:string,http:typeof fetch=fetch){
  const authorized=await rpc(env.url,env.serviceKey,'authorize_sync_scheduler_key',{candidate},http) as boolean;
  if(!authorized)throw Error('scheduler_rotation_key_not_installed');
  const status=await rpc(env.url,env.serviceKey,'sync_scheduler_status',{},http) as
    {installed:boolean;job_name:string;missing:string[]};
  if(!status.installed)throw Error(`scheduler_rotation_unhealthy:${status.missing.join(',')}`);
  return status;
}

async function finishRotation(env:{url:string;serviceKey:string},candidate:string,rollback:boolean,http:typeof fetch=fetch){
  return rpc(env.url,env.serviceKey,rollback?'rollback_sync_scheduler_rotation':'finalize_sync_scheduler_rotation',
    {candidate},http);
}

export function serveScheduler(){Deno.serve(async request=>{
  const schedulerKey=Deno.env.get('SYNC_SCHEDULER_KEY');
  if(request.method!=='POST')return json({},403);
  const url=Deno.env.get('SUPABASE_URL'),serviceKey=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    workerKey=Deno.env.get('ML_WORKER_KEY');
  if(!url||!serviceKey)return json({error:'scheduler_unconfigured'},503);
  const candidate=request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]??'';
  if(!await authorizeSchedule({url,serviceKey,schedulerKey},candidate))return json({},403);
  const action=new URL(request.url).pathname.split('/').pop();
  const control=action!=='sync-scheduler';
  try{
    if(action==='ready')return json({ready:true});
    if(action==='install')return json(await installSchedule({url,serviceKey,schedulerKey:schedulerKey??candidate}));
    if(action==='health')return json(await healthSchedule({url,serviceKey},candidate));
    if(action==='finalize')return json(await finishRotation({url,serviceKey},candidate,false));
    if(action==='rollback')return json(await finishRotation({url,serviceKey},candidate,true));
    return json(await runSchedule({url,serviceKey,workerKey:workerKey??candidate}));
  }catch(error){return json({error:'scheduler_failed',
    ...(control&&error instanceof Error?{detail:error.message}:{})},503)}
})}
if(import.meta.main)serveScheduler();
