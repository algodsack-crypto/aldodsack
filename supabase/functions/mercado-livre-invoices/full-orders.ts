import { integerMinor } from '../_shared/integrations/provider-contract.ts';
import { dispatchLines } from './dispatch.ts';

const dateFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo'});
export const dayOf=(time:number)=>dateFormat.format(time);
const hour=3600000;
type Page={end:number;start:number;offset:number};
export type Cursor={recent?:Page;back?:Page;through?:number;historyFrom?:string};
type RawOrder=Parameters<typeof dispatchLines>[0]&{
  id?:number;seller?:{id:number};shipping?:{id:number;logistic_type?:string};currency_id?:string;
  date_created:string;last_updated?:string;date_last_updated?:string;status:string;
};
type MoneyLine={unit_price?:number;sale_fee?:number};
export function fullOrder(row:RawOrder,seller:string) {
  if(!Number.isSafeInteger(row.id)||String(row.seller?.id)!==seller||row.currency_id!=='BRL'||
    !Number.isFinite(Date.parse(row.date_created))||!row.status)throw Error('invalid_order');
  const modified=new Date(row.last_updated??row.date_last_updated??row.date_created).toISOString();
  const detail=dispatchLines(row);
  if(row.status==='paid'&&!detail)throw Error('invalid_order_lines');
  const lines=row.status!=='paid'?[]:detail!.map((l,i)=>{
    const line=row.order_items![i] as MoneyLine;
    const amount=(n?:number)=>n==null?null:integerMinor(n)*l.quantity;
    return {id:l.listingId+':'+l.variationId,qty:l.quantity,gross:amount(line.unit_price),fee:amount(line.sale_fee)};
  });
  const logistic=row.shipping?.logistic_type;
  return {id:String(row.id),day:dayOf(Date.parse(row.date_created)),modified,
    shipment:Number.isSafeInteger(row.shipping?.id)?String(row.shipping!.id):null,
    is_full:logistic?logistic==='fulfillment':null,lines};
}

// Keep incremental updates and the bounded 90-day initial load independent. Retry the exact failed page.
export async function collectSales(seller:string,get:(path:string)=>Promise<Response>,cursor:Cursor,now:number) {
  const orders=new Map<string,ReturnType<typeof fullOrder>>();
  const next={...cursor};
  const errors:string[]=[];
  for(const mode of ['recent','back'] as const){
    const recent=mode==='recent';
    const end=recent?now:(cursor.back?.end??(now-hour));
    if(!recent&&end<now-91*24*hour)continue;
    let page=cursor[mode]??{end,start:recent?(cursor.through??now-hour):end-6*hour,offset:0};
    for(let i=0;i<(recent?2:5);i++){
      const key=recent?'order.date_last_updated':'order.date_created';
      const params=new URLSearchParams({seller,limit:'50',sort:'date_desc',offset:String(page.offset),
        [key+'.from']:new Date(page.start).toISOString(),[key+'.to']:new Date(page.end).toISOString()});
      try{
        const response=await get('/orders/search?'+params);
        if(response.status!==200){errors.push('orders:'+response.status);break;}
        const {paging,results}=await response.json();
        if(!Array.isArray(results)||paging?.offset!==page.offset||!Number.isSafeInteger(paging.total)||
          results.length!==Math.min(50,paging.total-page.offset))throw Error();
        if(paging.total>1000){
          if(page.end-page.start<2000)throw Error();
          const mid=Math.floor((page.start+page.end)/2);
          page=recent?{start:page.start,end:mid,offset:0}:{start:mid,end:page.end,offset:0};
          next[mode]=page;continue;
        }
        for(const raw of results){
          const row=fullOrder(raw,seller);
          if(!orders.has(row.id)||orders.get(row.id)!.modified<row.modified)orders.set(row.id,row);
        }
        if(page.offset+results.length>=paging.total){
          if(recent){next.through=page.end-60000;delete next.recent;}
          else {next.historyFrom=dayOf(page.start);next.back={start:page.start-6*hour,end:page.start,offset:0};}
          break;
        }
        page={...page,offset:page.offset+results.length};next[mode]=page;
      }catch{errors.push('orders:invalid');break;}
    }
    if(errors.length)break;
  }
  return {orders:[...orders.values()],next,errors};
}
