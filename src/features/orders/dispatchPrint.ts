import { invoke, isTauri } from '@tauri-apps/api/core';
import { supabase } from '../../lib/supabase';
import { fiscalRead } from './useFiscalPoll';
import { dispatchBatches,type DispatchItem,type Parcel,type PrintKind } from './dispatchPlan';
import { pickingOutput,pickingSheets,type PickingBlock } from './pickingSheet';

import { checkUniqueLabels,checkZplShipment,unpackZpl } from './zpl';

type PrintResult={shipment:string;pdf?:string;zpl2?:string;orders:{
  id:string;products?:DispatchItem[];buyer?:string;pack:string|null;items?:PickingBlock['items'];
}[]};

export async function pdfPreview(page:string){
  if(!isTauri())throw Error('Abra o aplicativo no Windows para visualizar a etiqueta.');
  return invoke<string>('dispatch_label_preview',{page});
}

export async function printer(kind:PrintKind|'sheet_pdf',pages:string[]){
  if(!isTauri())throw Error('Abra o aplicativo no Windows para imprimir.');
  await invoke('dispatch_print',{kind,pages});
}

export function checkBlock(parcel:Parcel,results:PrintResult[],kind:PrintKind){
  const result=results.find(row=>row.shipment===parcel.shipment);
  const fail=()=>new Error('Confira o envio '+parcel.shipment+' no Mercado Livre e atualize a fila.');
  if(!result||!Array.isArray(result.orders)||results.filter(row=>row.shipment===parcel.shipment).length!==1||result.orders.length!==parcel.rows.length||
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

export const position=(n:number)=>'#'+String(n).padStart(3,'0');
export function productList(items:DispatchItem[]){
  const sums=new Map<string,number>();
  for(const item of items){
    if(!item.product_key||!Number.isSafeInteger(item.quantity)||item.quantity<=0)throw Error('Item inválido.');
    sums.set(item.product_key,(sums.get(item.product_key)??0)+item.quantity);
  }
  return [...sums].sort(([a],[b])=>a<b?-1:a>b?1:0);
}

function verifyProducts(parcel:Parcel,result:PrintResult){
  for(const row of parcel.rows){
    const order=result.orders.find(o=>o.id===row.external_order_id);
    const live=order?.products;
    const planned=parcel.lines?.filter(line=>line.order_id===row.id);
    if(!live?.length||!planned?.length||live.some(line=>line.order_id!==row.id)||
        JSON.stringify(productList(live))!==JSON.stringify(productList(planned))||
        live.reduce((n,l)=>n+l.quantity,0)!==order?.items?.reduce((n,l)=>n+l.quantity,0)){
      throw Error('Produto, variação ou quantidade divergente no pedido '+row.external_order_id+'.');
    }
  }
}

type Progress=(value:string)=>void;
async function requestGroup(org:string,kind:PrintKind,group:Parcel[],current:()=>boolean,progress:Progress,preview:boolean,paired:boolean){
  const rows=group.flatMap(parcel=>parcel.rows);
  const body={org,action:'dispatch',kind,...(kind==='label'?{format:'zpl2',preview}:{}),paired,
    orderIds:rows.map(row=>row.id),shipments:group.flatMap(parcel=>parcel.rows.map(()=>parcel.shipment))};
  const range=position(group[0].number)+(group.length>1?' a '+position(group[group.length-1].number):'');
  let failed:Parcel|undefined;
  for(let attempt=0;attempt<3;attempt++){
    if(!current())throw Error('Lote interrompido.');
    try{
      const {data,error}=await fiscalRead(supabase!.functions.invoke('mercado-livre-invoices',{body}));
      if(!error&&Array.isArray(data?.results))return data.results as PrintResult[];
      const status=error?.context?.status;
      if(error?.context instanceof Response){
        const detail=await error.context.clone().json().catch(()=>null);
        failed=group.find(p=>p.shipment===detail?.shipment);
      }
      if(status&&status<500&&status!==408)break;
    }catch{ /* Only repeat the identical read. Never retry a Windows job. */ }
    if(attempt<2&&current()){
      progress('Nova consulta das posições '+range+' · tentativa '+(attempt+2)+' de 3');
      await new Promise(resolve=>setTimeout(resolve,750*(attempt+1)));
    }
  }
  if(failed)throw Error(position(failed.number)+' · não foi possível conferir o envio '+failed.shipment+' no Mercado Livre. Atualize a fila.');
  throw Error('Falha na consulta de '+range+'. Confira a conexão e tente novamente. Nenhum arquivo foi enviado.');
}

// Even if the provider returns rows out of order, append in frozen shipment order only.
export async function printPages(org:string,kind:PrintKind,parcels:Parcel[],current:()=>boolean,progress:Progress,
  preview=false,pairedBlocks?:PickingBlock[]){
  let previewPdf:string|undefined;
  const labels:string[]=[],blocks:PickingBlock[]=pairedBlocks??[];
  let prepared=0;
  for(const group of dispatchBatches(parcels)){
    progress('Conferindo envios no Mercado Livre · '+prepared+' de '+parcels.length);
    const results=await requestGroup(org,kind,group,current,progress,preview,!!pairedBlocks);
    if(!current())throw Error('Lote interrompido.');
    for(const parcel of group){
      try{
        const checked=checkBlock(parcel,results,kind);
        if(typeof checked==='string')labels.push(checked);
        if(pairedBlocks||kind==='sheet'){
          const block=typeof checked==='string'?checkBlock(parcel,results,'sheet'):checked;
          if(typeof block==='string')throw Error('Folha ausente.');
          if(pairedBlocks)verifyProducts(parcel,results.find(r=>r.shipment===parcel.shipment)!);
          blocks.push(block);
        }
      }catch(error){
        throw Error(position(parcel.number)+' · envio '+parcel.shipment+' · '+(error instanceof Error?error.message:'Dados incompletos.'));
      }
    }
    if(results.length!==group.length)throw Error(position(group[0].number)+' · resposta com envios adicionais.');
    if(kind==='label'&&preview){
      previewPdf=results[0]?.pdf;
      if(parcels.length!==1||!previewPdf?.startsWith('JVBERi0'))throw Error(position(group[0].number)+' · Prévia oficial indisponível.');
    }
    prepared+=group.length;
  }
  return {pages:kind==='label'||pairedBlocks?labels:pickingSheets(blocks),previewPdf};
}

export function batchSize(kind:PrintKind){return kind==='label'?50:10}

async function validateFiles(kind:PrintKind,pages:string[]){
  for(let i=0;i<pages.length;i+=batchSize(kind)){
    const batch=pages.slice(i,i+batchSize(kind));
    try{
      if(!isTauri())throw Error('Abra o aplicativo no Windows para validar a impressão.');
      await invoke('dispatch_validate',{kind:kind==='sheet'?'sheet_pdf':kind,pages:batch});
    }catch(e){
      const message=e instanceof Error?e.message:String(e);
      const file=Number(/Arquivo (\d+)/.exec(message)?.[1]??1);
      throw Error((kind==='label'?'Etiqueta ':'Página A4 ')+position(i+file)+' · '+message);
    }
  }
}

export async function prepareDispatch(org:string,kind:PrintKind,parcels:Parcel[],current:()=>boolean,progress:Progress,
  previewIndex?:number,single?:number){
  const blocks:PickingBlock[]=[],labels:string[]=[];
  const ids=new Set<string>(),orders=new Set<string>();
  let pdf:string|undefined;
  for(const [i,p] of parcels.entries()){
    if(p.number!==i+1||!p.shipment||ids.has(p.shipment))throw Error(position(i+1)+' · envio ausente ou repetido.');
    ids.add(p.shipment);
    for(const r of p.rows){
      if(orders.has(r.external_order_id))throw Error(position(i+1)+' · pedido repetido.');
      orders.add(r.external_order_id);
    }
  }
  // The PDF is requested only for the first label actually going to the printer.
  const chunks=previewIndex===undefined?[parcels]:
    [parcels.slice(0,previewIndex),parcels.slice(previewIndex,previewIndex+1),parcels.slice(previewIndex+1)];
  for(const [i,chunk] of chunks.entries()){
    if(!chunk.length)continue;
    const result=await printPages(org,kind,chunk,current,progress,previewIndex!==undefined&&i===1,blocks);
    labels.push(...result.pages);
    if(result.previewPdf)pdf=result.previewPdf;
  }
  progress(kind==='label'?'Comparando etiquetas e posições do lote…':'Gerando o PDF das folhas A4…');
  const seen=new Set<string>();
  for(const [i,label] of labels.entries()){
    try{await checkUniqueLabels([label],seen)}
    catch{throw Error(position(i+1)+' · Etiqueta repetida ou inválida.')}
  }
  const output=pickingOutput(blocks,kind==='sheet'&&single===undefined?'pdf':'layout');
  const sequence=output.positions.flat();
  if(!parcels.length||sequence.length!==parcels.length||blocks.length!==parcels.length||
    (kind==='label'&&labels.length!==parcels.length))throw Error('Quantidade de envios divergente do lote.');
  for(const [i,p] of parcels.entries()){
    if(sequence[i]!==p.number||blocks[i]?.shipment!==p.shipment||
      JSON.stringify(blocks[i]?.orders)!==JSON.stringify(p.rows.map(row=>row.external_order_id)))
      throw Error(position(i+1)+' · Sequência da Brother divergente.');
  }
  let sheets=output.pages;
  if(kind==='sheet'){
    if(single!==undefined)sheets=pickingOutput([blocks[single]],'pdf').pages;
    if(sheets.length!==(single===undefined?output.positions.length:1))throw Error('Quantidade de folhas A4 divergente.');
    await validateFiles('sheet',sheets);
  }else await validateFiles('label',labels);
  return {labels,sheets,pdf,positions:output.positions};
}
