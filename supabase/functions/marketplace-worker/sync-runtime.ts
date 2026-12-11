export type SyncOutcome='confirmed'|'retry'|'dead_letter'|'conflict'|'superseded';
type SyncError={status?:number;retryAfter?:number|null;message?:string};
type SyncResult={outcome:SyncOutcome;code?:string;retryAfterSeconds?:number;
  providerVersion?:string;observedQuantity?:number};
type WriteGuard={allowed:boolean;sourceVersion:number;desiredQuantity:number};

export function decideReconciliationAction(input:{desiredQuantity:number;observedQuantity:number;
  sourceUpdatedAt?:string;externalUpdatedAt?:string}){
  if(input.observedQuantity===input.desiredQuantity)return 'confirmed' as const;
  return 'write_central' as const;
}

export function computeRetryDelay(attempt:number,retryAfter:number|null|undefined,random=Math.random){
  const exponential=Math.min(3_600_000,Math.max(1,2**Math.min(Math.max(attempt,0),12))*1_000);
  const hinted=Math.max(exponential,(retryAfter??0)*1_000);
  return Math.min(3_600_000,Math.round(hinted+Math.max(0,Math.min(1,random()))*1_000));
}

export function classifySyncError(error:SyncError):{outcome:'retry'|'dead_letter';code:string;retryAfter?:number}{
  if(error.status===429)return {outcome:'retry',code:'rate_limited',...(error.retryAfter?{retryAfter:error.retryAfter}:{})};
  if(error.status===401||error.status===403||['reauthorization_required','writes_disabled'].includes(error.message??''))
    return {outcome:'dead_letter',code:'authorization'};
  if(error.message==='unsupported_stock')return {outcome:'dead_letter',code:'unsupported_stock'};
  if(['invalid_quantity','invalid_location','unmapped_location','invalid_variation','unmapped_line','provider_unavailable'].includes(error.message??''))
    return {outcome:'dead_letter',code:'invalid_request'};
  if(error.status&&error.status>=400&&error.status<500)return {outcome:'dead_letter',code:'provider_rejected'};
  return {outcome:'retry',code:'provider_unavailable'};
}

export async function processSyncJobs<T extends {stale?:boolean}>(jobs:T[],write:(job:T)=>Promise<{
  providerVersion?:string;observedQuantity?:number}>,finish:(job:T,result:SyncResult)=>Promise<void>){
  await Promise.all(jobs.map(async job=>{
    if(job.stale){await finish(job,{outcome:'superseded',code:'newer_source'});return}
    try{const result=await write(job);await finish(job,{outcome:'confirmed',...result})}
    catch(error){const classified=classifySyncError(error as SyncError);await finish(job,{...classified,
      retryAfterSeconds:classified.retryAfter})}
  }));
}

export async function executeConvergentWrite<T>(job:T,
  guard:(job:T,phase:'before'|'after',writtenVersion?:number)=>Promise<WriteGuard>,
  write:(job:T,prepared:WriteGuard)=>Promise<{providerVersion?:string;observedQuantity?:number}>,
  finish:(job:T,result:SyncResult)=>Promise<void>){
  const prepared=await guard(job,'before');
  if(!prepared.allowed)return 'superseded' as const;
  const result=await write(job,prepared);
  const current=await guard(job,'after',prepared.sourceVersion);
  if(!current.allowed)return 'compensating' as const;
  await finish(job,{outcome:'confirmed',...result});
  return 'confirmed' as const;
}
