export function invoiceGroups(orders:Array<{id:string;pack_id?:number|null}>,packs:Map<number,string[]>){
  const selected=new Set(orders.map(order=>order.id));
  const groups=new Map<string,{ids:string[];complete:boolean}>();
  for(const order of orders){
    const key=order.pack_id?`pack:${order.pack_id}`:`order:${order.id}`;
    if(groups.has(key))continue;
    const pack=order.pack_id?packs.get(order.pack_id):null;
    const complete=!order.pack_id||!!pack?.length&&pack.every(id=>selected.has(id));
    const ids=complete&&pack?pack:order.pack_id?
      orders.filter(item=>item.pack_id===order.pack_id).map(item=>item.id):[order.id];
    groups.set(key,{ids,complete});
  }
  return [...groups].map(([key,group])=>({key,...group}));
}

export function existingInvoiceState(invoices:Array<{id?:number|string}|null>){
  const found=invoices.filter(value=>value!==null);
  if(!found.length)return 'none';
  if(found.length!==invoices.length)return 'partial';
  return new Set(found.map(value=>String(value.id))).size===1?'complete':'divergent';
}

export async function mapInBatches<T,U>(items:T[],size:number,task:(item:T)=>Promise<U>){
  const results:U[]=[];
  for(let index=0;index<items.length;index+=size)
    results.push(...await Promise.all(items.slice(index,index+size).map(task)));
  return results;
}
