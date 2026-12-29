import { saleKey,labelState,type Order,type AgendaResult } from './dispatchAgenda';

export type DispatchItem={order_id:string;product_key:string;title:string;quantity:number};
export type Parcel={
  key:string; shipment:string; rows:Order[]; lines?:DispatchItem[]; number:number;
  product:string; count:number; title:string; units:number; ready:boolean; mixed:boolean;
};
export type PrintKind='sheet'|'label';
export type PrintLot={keys:string[];members?:string[][];label:number;sheet:number;reverse:boolean;uncertain?:PrintKind};

const collator=new Intl.Collator('pt-BR',{numeric:true});
function compare(a:string,b:string){
  return collator.compare(a,b)||(a<b?-1:a>b?1:0);
}

// Unmapped listings can share a seller SKU. Keep the full lookup key on the original line.
function productKey(item:DispatchItem){
  return item.product_key.replace(/^sku:(.+):ml:[^:]+:[^:]+:([^:]*)$/,'sku:$1:ml:$2');
}

function validLine(item:DispatchItem){
  return typeof item.product_key==='string'&&item.product_key.trim().length>0&&
    Number.isSafeInteger(item.quantity)&&item.quantity>0;
}

const packKey=(row:Order)=>row.marketplace_account_id+':'+row.pack_id;

export function rankDispatch(rows:Order[],agenda:Record<string,AgendaResult>,items:DispatchItem[],lot?:PrintLot){
  const lines=new Map<string,DispatchItem[]>(),groups=new Map<string,Order[]>();
  for(const item of items){
    if(!lines.has(item.order_id))lines.set(item.order_id,[]);
    lines.get(item.order_id)!.push(item);
  }
  for(const orderLines of lines.values()){
    orderLines.sort((a,b)=>compare(a.product_key,b.product_key)||a.quantity-b.quantity||compare(a.title,b.title));
  }
  const seen=new Set<string>(),packs=new Map<string,string|null>();
  for(const row of rows){
    if(seen.has(row.id))continue;
    seen.add(row.id);
    const key=saleKey(row,agenda[row.id]);
    // The provider requires every order in a pack in the same shipment request.
    if(row.pack_id){
      const pack=packKey(row);
      if(!packs.has(pack))packs.set(pack,key);
      else if(packs.get(pack)!==key)packs.set(pack,null);
    }
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key)!.push(row);
  }
  const counts=new Map<string,number>();
  const parcels:Parcel[]=[];
  for(const [key,group] of groups){
    group.sort((a,b)=>compare(a.external_order_id,b.external_order_id)||compare(a.id,b.id));
    const shipment=agenda[group[0].id]?.shipmentId??group[0].shipment_id??'';
    const members=new Set(group.map(row=>row.external_order_id));
    const contents=group.flatMap(row=>lines.get(row.id)??[]);
    const units=contents.every(validLine)?contents.reduce((n,item)=>n+item.quantity,0):0;
    const complete=units>0&&Number.isSafeInteger(units)&&members.size===group.length&&group.every(row=>
      lines.has(row.id)&&(!row.pack_id||packs.get(packKey(row))===key)&&
      (agenda[row.id]?.orders??[]).every(id=>members.has(id)));
    const products=complete?contents.map(productKey):[];
    const mixed=products.some(key=>key!==products[0]);
    const product=mixed?'':products[0]??'';
    // Mixed shipments contribute to daily demand, but occupy just one position at the end.
    products.forEach((sku,i)=>counts.set(sku,(counts.get(sku)??0)+contents[i].quantity));
    const sku=product.startsWith('sku:')?product.slice(4).replace(/:(?:ml:)?[^:]*$/,''):'';
    const title=!complete?'Produto a conferir':mixed?'Pedido misto':contents[0].title+(sku?' · '+sku:'');
    parcels.push({key,shipment,rows:group,lines:complete?contents:[],number:0,product,count:0,title,mixed,
      units:complete?units:0,
      ready:!!shipment&&complete&&group.every(row=>row.status==='paid'&&
        agenda[row.id]?.shipmentStatus==='ready_to_ship'&&agenda[row.id].logisticType!=='fulfillment'&&
        ['printed','ready'].includes(labelState(agenda[row.id])))});
  }
  const fixed=new Map(lot?.keys.map((key,i)=>[key,i+1]));
  for(const parcel of parcels)parcel.count=counts.get(parcel.product)??0;
  parcels.sort((a,b)=>(fixed.get(a.key)??Infinity)-(fixed.get(b.key)??Infinity)||
    Number(a.mixed)-Number(b.mixed)||b.count-a.count||
    compare(a.product,b.product)||compare(a.key,b.key));
  const index=new Map<string,Parcel>();
  let next=fixed.size;
  for(const parcel of parcels){
    parcel.number=fixed.get(parcel.key)??++next;
    for(const row of parcel.rows)index.set(row.id,parcel);
  }
  return {parcels,index};
}

// Only simple shipments actually in this lot determine the picking order.
// Day totals include mixed packages and unselected sales and are for reporting only.
export function groupPrintLot(parcels:Parcel[]){
  const groups=new Map<string,{units:number;shipments:number}>();
  for(const parcel of parcels){
    if(parcel.mixed)continue;
    const group=groups.get(parcel.product)??{units:0,shipments:0};
    group.units+=parcel.units;
    group.shipments++;
    groups.set(parcel.product,group);
  }
  const ordered=[...parcels].sort((a,b)=>{
    if(a.mixed||b.mixed)return Number(a.mixed)-Number(b.mixed)||compare(a.key,b.key);
    const left=groups.get(a.product)!,right=groups.get(b.product)!;
    return Number(left.shipments===1)-Number(right.shipments===1)||
      right.units-left.units||compare(a.product,b.product)||compare(a.key,b.key);
  });
  return {ordered,groups};
}

// Account and provider request limits never split a shipment or change the print order.
export function dispatchBatches(parcels:Parcel[]){
  const batches:Parcel[][]=[];
  const shipments=new Set<string>();
  let size=0;
  for(const parcel of parcels){
    if(!parcel.ready||!parcel.shipment||!parcel.rows.length)throw Error('Confira o envio antes de imprimir.');
    if(shipments.has(parcel.shipment))throw Error('Envio repetido no lote de impressão.');
    shipments.add(parcel.shipment);
    const last=batches.at(-1);
    if(parcel.rows.length>50)throw Error('Envio acima do limite de 50 pedidos do Mercado Livre.');
    if(!last||last.length>=20||size+parcel.rows.length>50||
      last[0].rows[0].marketplace_account_id!==parcel.rows[0].marketplace_account_id){
      batches.push([parcel]);size=parcel.rows.length;
    }else{last.push(parcel);size+=parcel.rows.length;}
  }
  return batches;
}
