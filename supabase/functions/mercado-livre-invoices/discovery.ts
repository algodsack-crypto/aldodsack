import { dispatchLines } from './dispatch.ts';
import { integerMinor } from '../_shared/integrations/provider-contract.ts';

export type DiscoveredSale={
  id:string;status:'paid'|'cancelled';pack:string|null;shipmentId:string;
  lines?:ReturnType<typeof dispatchLines>;
  updatedAt:string;currency:string;totalMinor:number|null;
};

const pageSize=50;
const saoPauloHour=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',hourCycle:'h23'});

export function discoveryStart(through:number){
  const date=new Date(through);
  const localHour=Number(saoPauloHour.format(date));
  return date.setUTCHours(date.getUTCHours()-localHour-24,0,0,0);
}

function safeId(value:unknown){
  if((typeof value!=='number'&&typeof value!=='string')||!Number.isSafeInteger(Number(value))||
    !/^[1-9]\d*$/.test(String(value)))throw Error('invalid_order_id');
  return String(value);
}

function timestamp(value:unknown){
  const time=typeof value==='string'?Date.parse(value):NaN;
  return Number.isFinite(time)?new Date(time).toISOString():null;
}

function totalMinor(value:unknown){
  if(typeof value!=='number'&&(typeof value!=='string'||!/^\d+(\.\d+)?$/.test(value)))return null;
  if(!Number.isFinite(Number(value))||Number(value)<0)return null;
  const amount=integerMinor(value);
  return Number.isSafeInteger(amount)?amount:null;
}

export async function discoverSales(api:(path:string)=>Promise<Response>,seller:string,from:number,to:number,
  save:(rows:DiscoveredSale[])=>Promise<void>):Promise<number>{
  if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||from>=to||to-from>2*86400000||
    !Number.isFinite(new Date(to).getTime()))throw Error('invalid_window');
  safeId(seller);
  const seen=new Set<string>();
  let saved=0;

  async function scan(start:number,end:number):Promise<void>{
    const params=new URLSearchParams({seller,'order.date_created.from':new Date(start).toISOString(),
      'order.date_created.to':new Date(end).toISOString(),sort:'date_desc',limit:String(pageSize)});
    let total:number|undefined;
    for(let offset=0;total===undefined||offset<total;offset+=pageSize){
      params.set('offset',String(offset));
      const response=await api('/orders/search?'+params);
      if(!response.ok)throw Error('order_search_failed');
      const data=await response.json().catch(()=>null);
      const {paging,results}=data??{};
      const pageTotal:unknown=paging?.total;
      if(!Array.isArray(results)||typeof pageTotal!=='number'||!Number.isSafeInteger(pageTotal)||pageTotal<0||
        paging.offset!==offset||paging.limit!==pageSize||results.length!==Math.min(pageSize,pageTotal-offset)||
        (total!==undefined&&pageTotal!==total))throw Error('order_search_paging');
      total=pageTotal;
      for(const order of results){
        if(order?.seller?.id==null||safeId(order.seller.id)!==seller)throw Error('order_ownership');
      }
      if(total>1000){
        if(start===end)throw Error('order_search_overflow');
        // Os limites são inclusivos. A metade mais recente vem primeiro para manter date_desc.
        const middle=start+Math.floor((end-start)/2),before=seen.size;
        await scan(middle+1,end);
        await scan(start,middle);
        if(seen.size-before!==total)throw Error('order_search_total');
        return;
      }

      const rows:DiscoveredSale[]=[];
      for(const order of results){
        const id=safeId(order.id),status=order.status;
        if(seen.has(id))throw Error('order_search_duplicate');
        seen.add(id);
        if((status!=='paid'&&status!=='cancelled')||order.shipping?.id==null)continue;
        const updatedAt=timestamp(order.last_updated)??timestamp(order.date_created);
        const currency=order.currency_id??'BRL';
        if(!updatedAt||typeof currency!=='string'||!/^[A-Z]{3}$/.test(currency))throw Error('invalid_order');
        const lines=dispatchLines(order);
        rows.push({id,status,...(lines?{lines}:{}),pack:order.pack_id==null?null:safeId(order.pack_id),shipmentId:safeId(order.shipping.id),
          updatedAt,currency,totalMinor:totalMinor(order.total_amount)});
      }
      if(rows.length){
        saved+=rows.length;
        await save(rows);
      }
    }
  }
  await scan(from,to);
  return saved;
}
