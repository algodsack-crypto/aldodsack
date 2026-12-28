import { supabase } from '../../lib/supabase';
import { fiscalRead } from './useFiscalPoll';
import {dispatchWindow,needsDispatchCheck,localDay,type Order} from './dispatchAgenda';

export async function readFiscalQueue(org:string,day:string,current:()=>boolean){
  const rows:Order[]=[];
  const days=dispatchWindow(localDay(new Date()));
  let cursor='';
  while(true){
    if(!current())return null;
    const {data,error}=await fiscalRead(supabase!.rpc('fiscal_day_queue',{
      org_id:org,dispatch_day:day,result_offset:0,result_limit:500,result_after:cursor,
    }));
    if(error||!Array.isArray(data))throw error??Error('invalid_queue');
    rows.push(...(data as Order[]).filter(row=>needsDispatchCheck(row,days)&&(!row.dispatch_at||localDay(row.dispatch_at)===day)));
    if(data.length<500)break;
    const last=(data.at(-1) as Order).queue_cursor;
    if(!last||last===cursor)throw Error('invalid_queue_cursor');
    cursor=last;
  }
  return rows;
}
