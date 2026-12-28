import { Buffer } from 'node:buffer';

type OrderLine = {
  item?: { id?:string; title?:string; seller_sku?:string; seller_custom_field?:string;
    variation_id?:number|string|null; variation_attributes?:Array<{name?:string;value_name?:string}> };
  quantity?:number;
};
export type DispatchFields = {
  buyer?: {first_name?:string;last_name?:string;nickname?:string};
  order_items?: OrderLine[];
};

function text(value:unknown) {
  return typeof value==='string'?value.trim():'';
}

// A partial basket would look like a single-product order. Never keep just the valid lines.
export function dispatchLines(value:DispatchFields) {
  const lines=value.order_items;
  if(!Array.isArray(lines)||!lines.length||lines.some(line=>!text(line?.item?.id)||
    !Number.isSafeInteger(line.quantity)||!(Number(line.quantity)>0)))return undefined;
  return lines.map(({item,quantity})=>({listingId:item!.id!,variationId:String(item!.variation_id??''),quantity:quantity!,
    title:text(item!.title),sku:text(item!.seller_sku)||text(item!.seller_custom_field)}));
}

export function pickingDetails(value:DispatchFields){
  if(!dispatchLines(value))throw Error('missing_items');
  const name=[text(value.buyer?.first_name),text(value.buyer?.last_name)].filter(Boolean).join(' ');
  return {
    buyer:name||text(value.buyer?.nickname),
    items:value.order_items!.map(({item,quantity})=>{
      const variation=(item!.variation_attributes??[]).map(attr=>
        [text(attr.name),text(attr.value_name)].filter(Boolean).join(': ')).filter(Boolean);
      const sku=text(item!.seller_sku)||text(item!.seller_custom_field);
      if(!variation.length&&item!.variation_id!=null)variation.push('Variação '+item!.variation_id);
      return {title:text(item!.title)||item!.id!,variation,sku,quantity};
    }),
  };
}

const maxLabelBytes=2_000_000;

function isThermalLabel(bytes:Buffer){
  // Check ZIP signatures only. The desktop extracts the archive.
  if(bytes.indexOf('PK\x03\x04')===0){
    const directory=bytes.indexOf('PK\x01\x02');
    const footer=bytes.lastIndexOf('PK\x05\x06');
    return directory>0&&footer>directory&&footer+22<=bytes.length&&
      footer+22+bytes.readUInt16LE(footer+20)===bytes.length;
  }
  let start=bytes.indexOf('\ufeff')===0?3:0,end=bytes.length;
  const whitespace=(byte:number)=>byte===32||byte===9||byte===10||byte===13;
  while(start<end&&whitespace(bytes[start]))start++;
  while(end>start&&whitespace(bytes[end-1]))end--;
  return end-start>=6&&bytes.indexOf('^XA',start)===start&&bytes.indexOf('^XZ',end-3)===end-3;
}

export async function labelPage(response:Response,format:'pdf'|'zpl2'='pdf'){
  if(!response.ok)throw Error('label_unavailable');
  if(!response.body||Number(response.headers.get('content-length'))>maxLabelBytes){
    await response.body?.cancel();
    throw Error('invalid_label');
  }
  const reader=response.body.getReader();
  const buffer=Buffer.alloc(maxLabelBytes);
  let length=0;
  while(true){
    const {done,value}=await reader.read();
    if(done)break;
    if(length+value.length>maxLabelBytes){
      await reader.cancel();
      throw Error('invalid_label');
    }
    buffer.set(value,length);
    length+=value.length;
  }
  const bytes=buffer.subarray(0,length);
  const valid=format==='zpl2'?isThermalLabel(bytes):bytes.indexOf('%PDF-')===0;
  if(!valid)throw Error('invalid_label');
  return bytes.toString('base64');
}
