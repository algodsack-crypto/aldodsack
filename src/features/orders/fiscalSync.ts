import { supabase } from '../../lib/supabase';
import { fiscalRead } from './useFiscalPoll';
import {dispatchWindow,needsDispatchCheck,localDay,type Order} from './dispatchAgenda';

export async function readFiscalQueue(org:string,current:()=>boolean){
  const rows:Order[]=[];
  const days=dispatchWindow(localDay(new Date()));
  let cursor='';
  while(current()){
    const {data,error}=await fiscalRead(supabase!.rpc('fiscal_queue',{
      org_id:org,result_offset:0,result_limit:500,result_after:cursor,
    }));
    if(error||!Array.isArray(data))throw error??Error('invalid_queue');
    rows.push(...(data as Order[]).filter(row=>needsDispatchCheck(row,days)));
    if(data.length<500)break;
    const last=(data.at(-1) as Order).queue_cursor;
    if(!last||last===cursor)throw Error('invalid_queue_cursor');
    cursor=last;
  }
  return rows;
}

// Keep the same time boundary for every page, even if new orders arrive while scanning.
export async function discoverOrders(org:string,current:()=>boolean,progress:(message:string)=>void){
  const accounts=await fiscalRead(supabase!.functions.invoke('mercado-livre-invoices',{body:{org,action:'accounts'}}));
  const {accountIds,through}=accounts.data??{};
  if(accounts.error||!Array.isArray(accountIds)||!accountIds.length||!Number.isSafeInteger(through))
    throw Error('accounts_unavailable');
  let failures=0;
  for(const [index,account] of accountIds.entries()){
    if(!current())break;
    progress(`Buscando vendas recentes no Mercado Livre · conta ${index+1} de ${accountIds.length}`);
    try{
      const {data,error}=await fiscalRead(supabase!.functions.invoke('mercado-livre-invoices',{
        body:{org,account,action:'discover',through,part:0},
      }));
      if(error||!Number.isSafeInteger(data?.count))failures++;
    }catch{failures++}
  }
  return failures;
}
