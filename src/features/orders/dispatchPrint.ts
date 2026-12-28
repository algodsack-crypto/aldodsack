import { invoke, isTauri } from '@tauri-apps/api/core';
import { supabase } from '../../lib/supabase';
import { fiscalRead } from './useFiscalPoll';
import { dispatchBatches,type Parcel,type PrintKind } from './dispatchPlan';
import { pickingSheets,type PickingBlock } from './pickingSheet';

import { checkZplShipment,unpackZpl } from './zpl';

type PrintResult={shipment:string;pdf?:string;zpl2?:string;orders:{
  id:string;buyer?:string;pack:string|null;items?:PickingBlock['items'];
}[]};

export async function labelPreview(page:string){
  if(!isTauri())throw Error('Abra o aplicativo no Windows para visualizar a etiqueta.');
  return invoke<string>('dispatch_label_preview',{page});
}

export async function printer(kind:PrintKind,pages:string[]){
  if(!isTauri())throw Error('Abra o aplicativo no Windows para imprimir.');
  await invoke('dispatch_print',{kind,pages});
}

export function checkBlock(parcel:Parcel,results:PrintResult[],kind:PrintKind){
  const result=results.find(row=>row.shipment===parcel.shipment);
  const fail=()=>new Error('Confira o envio '+parcel.shipment+' no Mercado Livre e atualize a fila.');
  if(!result||result.orders.length!==parcel.rows.length||
    parcel.rows.some(row=>!result.orders.some(order=>order.id===row.external_order_id)))throw fail();
  const lines=parcel.rows.map(row=>result.orders.find(order=>order.id===row.external_order_id)!);
  if(kind==='label'){
    if(!result.zpl2)throw fail();
    const label=unpackZpl(result.zpl2);
    checkZplShipment(label,parcel.shipment);
    return label;
  }
  const items=lines.flatMap(order=>order.items??[]);
  if(lines.some(order=>!order.items?.length)||items.some(item=>!item.title||!Number.isSafeInteger(item.quantity)||item.quantity<1)||
    items.reduce((n,item)=>n+item.quantity,0)!==parcel.units)throw fail();
  const buyers=new Set(lines.map(order=>order.buyer).filter(Boolean));
  if(buyers.size>1)throw fail();
  return {number:parcel.number,shipment:parcel.shipment,pack:lines[0].pack,
    buyer:[...buyers][0]||parcel.rows[0].customer_name||'Comprador não informado',
    orders:lines.map(order=>order.id),items} satisfies PickingBlock;
}

export async function printPages(org:string,kind:PrintKind,parcels:Parcel[],current:()=>boolean,progress:(value:string)=>void,preview=false){
  let previewPdf:string|undefined;
  const labels:string[]=[],blocks:PickingBlock[]=[];
  let prepared=0;
  for(const group of dispatchBatches(parcels)){
    if(!current())throw Error('Lote interrompido.');
    progress('Conferindo envios no Mercado Livre · '+prepared+' de '+parcels.length);
    const rows=group.flatMap(parcel=>parcel.rows);
    const {data,error}=await fiscalRead(supabase!.functions.invoke('mercado-livre-invoices',{body:{
      org,action:'dispatch',kind,...(kind==='label'?{format:'zpl2',preview}:{}),orderIds:rows.map(row=>row.id),
      shipments:group.flatMap(parcel=>parcel.rows.map(()=>parcel.shipment)),
    }}));
    if(error||!Array.isArray(data?.results)||data.results.length!==group.length)
      throw Error('Falha ao conferir o lote a partir do envio '+group[0].shipment+'. Atualize a fila e confira os pedidos.');
    if(kind==='label'&&preview){
      previewPdf=data.results[0]?.pdf;
      if(parcels.length!==1||!previewPdf?.startsWith('JVBERi0'))throw Error('Prévia oficial da etiqueta indisponível.');
    }
    for(const parcel of group){
      const checked=checkBlock(parcel,data.results,kind);
      if(typeof checked==='string')labels.push(checked);
      else blocks.push(checked);
    }
    prepared+=group.length;
  }
  return {pages:kind==='label'?labels:pickingSheets(blocks),previewPdf};
}
