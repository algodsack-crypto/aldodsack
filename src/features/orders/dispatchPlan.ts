import { saleKey,labelState,type Order,type AgendaResult } from './dispatchAgenda';

export type DispatchItem={order_id:string;product_key:string;title:string;quantity:number};
export type Parcel={
  key:string; shipment:string; rows:Order[]; number:number;
  product:string; count:number; title:string; units:number; ready:boolean; mixed:boolean;
};
export type PrintKind='sheet'|'label';
export type PrintLot={keys:string[];members?:string[][];label:number;sheet:number;reverse:boolean;uncertain?:PrintKind};

export function rankDispatch(rows:Order[],agenda:Record<string,AgendaResult>,items:DispatchItem[],lot?:PrintLot){
  const lines=new Map<string,DispatchItem[]>(),groups=new Map<string,Order[]>();
  for(const item of items){
    if(!item.product_key||!Number.isSafeInteger(item.quantity)||item.quantity<=0)continue;
    if(!lines.has(item.order_id))lines.set(item.order_id,[]);
    lines.get(item.order_id)!.push(item);
  }
  for(const row of rows){
    const key=saleKey(row,agenda[row.id]);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key)!.push(row);
  }
  const counts=new Map<string,number>();
  const parcels:Parcel[]=[];
  for(const [key,group] of groups){
    const shipment=agenda[group[0].id]?.shipmentId??group[0].shipment_id??'';
    const complete=group.every(row=>lines.has(row.id));
    const contents=group.flatMap(row=>lines.get(row.id)??[]);
    const products=new Set(contents.map(line=>line.product_key));
    const mixed=products.size>1;
    const product=complete&&!mixed?contents[0].product_key:'';
    if(product)counts.set(product,(counts.get(product)??0)+group.length);
    const sku=product.startsWith('sku:')?product.split(':')[1]:'';
    const title=!complete?'Produto a conferir':mixed?'Pedido misto':contents[0].title+(sku?' · '+sku:'');
    parcels.push({key,shipment,rows:group,number:0,product,count:0,title,mixed,
      units:contents.reduce((n,item)=>n+item.quantity,0),
      ready:!!shipment&&complete&&group.every(row=>['printed','ready'].includes(labelState(agenda[row.id])))});
  }
  const fixed=new Map(lot?.keys.map((key,i)=>[key,i+1]));
  for(const parcel of parcels)parcel.count=counts.get(parcel.product)??0;
  const compare=new Intl.Collator('pt-BR',{numeric:true});
  parcels.sort((a,b)=>(fixed.get(a.key)??Infinity)-(fixed.get(b.key)??Infinity)||
    Number(a.mixed)-Number(b.mixed)||b.count-a.count||
    compare.compare(a.product,b.product)||compare.compare(a.key,b.key));
  const index=new Map<string,Parcel>();
  let next=fixed.size;
  for(const parcel of parcels){
    parcel.number=fixed.get(parcel.key)??++next;
    for(const row of parcel.rows)index.set(row.id,parcel);
  }
  return {parcels,index};
}

// Account and provider request limits never split a shipment or change the print order.
export function dispatchBatches(parcels:Parcel[]){
  const batches:Parcel[][]=[];
  let size=0;
  for(const parcel of parcels){
    const last=batches.at(-1);
    if(parcel.rows.length>50)throw Error('Envio acima do limite de 50 pedidos do Mercado Livre.');
    if(!last||last.length>=20||size+parcel.rows.length>50||
      last[0].rows[0].marketplace_account_id!==parcel.rows[0].marketplace_account_id){
      batches.push([parcel]);size=parcel.rows.length;
    }else{last.push(parcel);size+=parcel.rows.length;}
  }
  return batches;
}
