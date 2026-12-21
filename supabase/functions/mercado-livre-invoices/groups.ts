export function invoiceGroups(orders:Array<{id:string;pack_id?:number|null}>,packs:Map<number,string[]>){
  const selected=new Set(orders.map(order=>order.id));
  const groups=new Map<string,string[]>();
  for(const order of orders){
    const key=order.pack_id?`pack:${order.pack_id}`:`order:${order.id}`;
    if(!groups.has(key))groups.set(key,order.pack_id?packs.get(order.pack_id)??[]:[order.id]);
  }
  for(const [key,ids] of groups)if(!ids.length||ids.some(id=>!selected.has(id)))throw Error(`incomplete_pack:${key}`);
  return [...groups].map(([key,ids])=>({key,ids}));
}

export async function mapInBatches<T,U>(items:T[],size:number,task:(item:T)=>Promise<U>){
  const results:U[]=[];
  for(let index=0;index<items.length;index+=size)
    results.push(...await Promise.all(items.slice(index,index+size).map(task)));
  return results;
}
