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

export async function labelPage(response:Response){
  if(!response.ok)throw Error('label_unavailable');
  const bytes=new Uint8Array(await response.arrayBuffer());
  if(bytes.length>2_000_000||String.fromCharCode(...bytes.subarray(0,5))!=='%PDF-')throw Error('invalid_label');
  let raw='';
  for(let offset=0;offset<bytes.length;offset+=8192)raw+=String.fromCharCode(...bytes.subarray(offset,offset+8192));
  return btoa(raw);
}
