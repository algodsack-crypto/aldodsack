import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { labelState, type Order, type AgendaResult, type LabelState } from './dispatchAgenda';
import { groupPrintLot, rankDispatch, type Parcel, type DispatchItem, type PrintKind, type PrintLot } from './dispatchPlan';
import type { DispatchPreviewData } from './DispatchPreview';
import { printChunk, batchSize, pdfPreview, position, prepareDispatch, printer, productList } from './dispatchPrint';
import { zplBytes,type ShippingDocument } from './zpl';
import { fiscalRead } from './useFiscalPoll';

type Lot=PrintLot & {
  id?:string; products?:string[]; pagination?:number[][];
  remaining?:PrintKind[];
  pending?:{kind:PrintKind;from:number;end:number;single?:number;final?:boolean};
  jobs?:{kind:PrintKind;from:number;end:number;single?:number;at:string;manual?:boolean}[];
};
type Output={kind:PrintKind;pages:string[];from:number;documents:(ShippingDocument|undefined)[]};
type Preview = DispatchPreviewData & {id:number;key:string;outputs?:Output[];plan:Lot};
function signature(parcel:Parcel){
  return JSON.stringify([parcel.shipment,parcel.mixed,parcel.rows.map(r=>[
    r.external_order_id,productList((parcel.lines??[]).filter(line=>line.order_id===r.id)),
  ])]);
}
const printers={label:'Zebra ZD220',sheet:'Brother DCP-T530DW'};
const storageKey=(org:string,day:string)=>'dispatch-v1/'+org+'/'+day;
function savedLot(key:string):Lot|undefined{
  try{
    const saved=JSON.parse(localStorage.getItem(key)??'null');
    if(!saved)return;
    if(Array.isArray(saved?.keys)&&saved.keys.length&&saved.keys.every((k:unknown)=>typeof k==='string')&&
      [saved.sheet,saved.label].every(n=>Number.isSafeInteger(n)&&n>=0))return saved;
  }catch{ /* Fail closed if the local record cannot be read. */ }
  return {keys:[],label:0,sheet:0,reverse:false};

}

export function useDispatchPrint(org:string,day:string,rows:Order[],agenda:Record<string,AgendaResult>,
  query:string,filter:LabelState|'',selected:string[],revision:Order[],active=true,onClosed?:()=>void){
  const key=storageKey(org,day),historyKey=key+'/last';
  const [lots,setLots]=useState<Record<string,Lot|undefined>>({});
  const lot=useMemo(()=>lots[key]??savedLot(key),[lots,key]);

  const lastLot=useMemo(()=>lots[historyKey]??savedLot(historyKey),[lots,historyKey]);
  const followup=useRef<{key:string;kind:PrintKind;id:string}|undefined>(undefined);
  const [sending,setSending]=useState(false);
  const [preview,setPreview]=useState<Preview>();
  const generation=useRef(0);
  const busy=sending||!!preview;
  const [individual,setIndividual]=useState('');
  const [message,setMessage]=useState('');
  const running=useRef(false),mounted=useRef(false);
  const [products,setProducts]=useState<{scope:string;revision:Order[];items:DispatchItem[];failed?:boolean}>();
  const ids=rows.filter(row=>agenda[row.id]?.shipmentId||row.shipment_id).map(row=>row.id).sort().join(',');
  const scope=key+'/'+ids;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
  useEffect(()=>{setMessage('');setIndividual('');generation.current++;setPreview(undefined)},[key]);
  useEffect(()=>{
    if(!active||!ids||!supabase||(products?.scope===scope&&products.revision===revision))return;
    let current=true;
    const timer=setTimeout(async()=>{
      const items:DispatchItem[]=[];
      const orderIds=ids.split(',');
      try{
        for(let i=0;i<orderIds.length&&current;i+=250){
          const {data,error}=await fiscalRead(supabase!.rpc('fiscal_dispatch_items',{
            org_id:org,order_ids:orderIds.slice(i,i+250),
          }));
          if(error||!Array.isArray(data)||data.length>=1000)throw Error('items_unavailable');
          items.push(...data);
        }
        const known=new Set(items.map(item=>item.order_id));
        const missing=new Map<string,string[]>();
        for(const row of rows){
          if(!row.marketplace_account_id||known.has(row.id)||!(agenda[row.id]?.shipmentId||row.shipment_id))continue;
          if(!missing.has(row.marketplace_account_id))missing.set(row.marketplace_account_id,[]);
          missing.get(row.marketplace_account_id)!.push(row.id);
        }
        for(const group of missing.values())for(let i=0;i<group.length&&current;i+=50){
          try{
            const {data,error}=await fiscalRead(supabase!.functions.invoke('mercado-livre-invoices',{
              body:{org,action:'dispatch_items',orderIds:group.slice(i,i+50)},
            }));
            if(!error&&Array.isArray(data?.results))items.push(...data.results);
          }catch{ /* Unidentified products stay visible and cannot be printed. */ }
        }
        if(current)setProducts({scope,revision,items});
      }catch{if(current)setProducts({scope,revision,items:[],failed:true})}
    },150);
    return()=>{current=false;clearTimeout(timer)};
  },[scope,ids,org,revision,active]);
  const loaded=products?.scope===scope;
  const plan=useMemo(()=>rankDispatch(rows,agenda,loaded?products.items:[],lot),[rows,agenda,loaded,products,lot]);
  const parcels=plan.parcels;
  const selectedSet=new Set(selected);
  const matches=parcels.filter(p=>p.ready&&p.rows.some(row=>selectedSet.has(row.id)));
  const available=parcels.filter(p=>p.ready&&(!filter||p.rows.some(r=>labelState(agenda[r.id])===filter)));
  const candidates=selected.length?matches:available;
  // One position per shipment, shared by the table, ZPL, preview and A4.
  const byKey=new Map(parcels.map(p=>[p.key,p]));
  const included=lot?lot.keys.flatMap(key=>byKey.get(key)??[]):candidates;
  const {ordered,groups}=groupPrintLot(included);
  const printable=(lot?included:ordered).map((p,i)=>({...p,number:i+1}));
  const members=printable.map(p=>p.rows.map(row=>row.external_order_id).sort());
  const signatures=printable.map(signature);
  const positions=new Map((lot?.keys??printable.map(p=>p.key)).map((key,i)=>[key,i+1]));
  // Keep the day table stable as the operator selects rows across a page.
  const tablePositions=selected.length&&!lot?
    new Map(groupPrintLot(available).ordered.map((p,i)=>[p.key,i+1])):positions;
  const invalid=lot&&(!lot.keys.length||new Set(lot.keys).size!==lot.keys.length||lot.reverse||
    lot.label>lot.keys.length||lot.sheet>lot.keys.length||
    (lot.id&&(!Array.isArray(lot.products)||lot.products.length!==lot.keys.length||!Array.isArray(lot.members))));
  const changed=loaded&&lot?lot.keys.findIndex((id,i)=>printable[i]?.key!==id||!printable[i]?.ready||
    (lot.members!==undefined&&JSON.stringify(members[i])!==JSON.stringify(lot.members[i]))||
    (lot.products!==undefined&&lot.products[i]!==signatures[i])):-1;
  const incomplete=!lot&&parcels.some(p=>!p.ready&&p.rows.some(r=>
    ['printed','ready'].includes(labelState(agenda[r.id]))&&(selected.length?selectedSet.has(r.id):!filter||labelState(agenda[r.id])===filter)));
  const disabled=!active||busy||!loaded||!printable.length||!!invalid||changed>=0||incomplete||
    (!lot&&((!!query.trim()&&!selected.length)||selected.some(id=>!matches.some(p=>p.rows.some(r=>r.id===id)))));
  const hint=invalid?'Lote salvo incompatível. Confira a fila do Windows antes de encerrar o lote.':
    changed>=0?'Um envio do lote mudou na posição '+position(changed+1)+'. Impressão bloqueada.':
    !ids?(lot?'Nenhum envio do lote permanece neste dia.':''):!loaded?'Organizando produtos…':products.failed?'Falha ao consultar produtos. Atualize a fila.':
    incomplete?'Há envios com produtos ou pedidos incompletos. Confira os dados antes de imprimir.':
    lot?'Lote '+(lot.id?.slice(0,8)??'anterior')+' · '+lot.keys.length+' envios · Zebra '+lot.label+' etiqueta(s) na fila · Brother '+lot.sheet+' página(s) na fila':
    query.trim()&&!selected.length?'Selecione os pedidos da busca para imprimir.':
    (selected.length?'Seleção':'Impressão em massa')+' · '+printable.length+' de '+parcels.length+' envios do dia prontos e incluídos';
  let expected=lot;
  function assertCurrent(){
    if(JSON.stringify(savedLot(key))!==JSON.stringify(expected))throw Error('O lote mudou neste computador. Reabra a fila antes de imprimir.');
  }
  function save(next:Lot){
    assertCurrent();
    try{localStorage.setItem(key,JSON.stringify(next))}
    catch{throw Error('Não foi possível salvar o lote neste computador. Confira a fila do Windows.')}
    expected=next;
    setLots(previous=>({...previous,[key]:next}));
    return next;
  }
  function freeze(){
    if(lot?.id)return lot;
    return save({...lot,id:crypto.randomUUID(),members,keys:printable.map(p=>p.key),products:signatures,
      label:lot?.label??0,sheet:lot?.sheet??0,reverse:false});
  }
  function archive(completed:Lot){
    assertCurrent();
    try{
      localStorage.setItem(historyKey,JSON.stringify(completed));
      localStorage.removeItem(key);
    }catch{throw Error('Falha ao arquivar o lote. Confira a fila do Windows antes de repetir.')}
    expected=undefined;
    setLots(previous=>({...previous,[key]:undefined,[historyKey]:completed}));
    setIndividual('');
    onClosed?.();
    return completed;
  }

  // Older releases left completed lots active. Recover only confirmed work,
  // never a download, an incomplete run or a lot explicitly reopened by the user.
  useEffect(()=>{
    if(!active||busy||!lot?.id||lot.id===lastLot?.id||invalid||lot.pending||lot.uncertain||lot.remaining||
      !lot.jobs?.length||!lot.pagination?.length||(!lot.label&&!lot.sheet)||
      (lot.label&&lot.label!==lot.keys.length)||(lot.sheet&&lot.sheet!==lot.pagination.length))return;
    try{
      archive(lot);
      setMessage('Lote anterior concluído e encerrado. Histórico disponível no último lote.');
    }catch(error){setMessage((error as Error).message)}
  },[active,busy,lot,lastLot,invalid,key]);

  function reopen(kind?:PrintKind){
    if(lot||busy||running.current||!lastLot?.id||!active)return;
    try{
      if(JSON.stringify(savedLot(historyKey))!==JSON.stringify(lastLot))throw Error('O último lote mudou. Reabra a fila.');
      save(lastLot);
      if(kind)followup.current={key,kind,id:lastLot.id};
      setMessage('Último lote reaberto na ordem original.');
    }catch(error){setMessage((error as Error).message)}
  }
  useEffect(()=>{
    const request=followup.current;
    if(!request)return;
    followup.current=undefined;
    if(request.key===key&&request.id===lot?.id&&!disabled)void print(request.kind);
  },[key,lot,disabled]);

  function clear(){
    if(busy||running.current||!window.confirm('Encerrar o lote fixo? A ordem pode mudar no próximo lote. Confira se já enviou as etiquetas e as folhas às impressoras.'))return;
    try{assertCurrent();localStorage.removeItem(key)}
    catch{setMessage('O lote mudou ou está indisponível. Reabra a fila.');return}
    setLots(previous=>({...previous,[key]:undefined}));
    setIndividual('');
    setMessage('');
  }
  function cancelPreview(){
    if(running.current)return;
    generation.current++;
    setPreview(undefined);
  }
  useEffect(()=>{
    if(preview&&(!active||preview.key!==key||changed>=0)){
      cancelPreview();
      if(active)setMessage('A fila mudou. Confira os envios e prepare a impressão novamente.');
    }
  },[preview,key,changed,active]);

  function checkPagination(plan:Lot,pagination:number[][]){
    if(plan.pagination&&JSON.stringify(plan.pagination)!==JSON.stringify(pagination))
      throw Error('A paginação da Brother mudou. Confira o lote antes de imprimir.');
    return plan.pagination?plan:save({...plan,pagination});
  }
  async function print(request:PrintKind|'both',number?:number){
    if(running.current||disabled||lot?.uncertain)return;
    if(number!==undefined&&(request==='both'||!Number.isSafeInteger(number)||number<1||number>printable.length))return;
    // A retry must not repeat a destination that already accepted its entire part.
    const remaining=lot?.remaining;
    const kind=remaining?.length===1?remaining[0]:request;
    if(remaining?.length&&(number!==undefined||(request!=='both'&&(remaining.length>1||request!==kind)))){
      setMessage('Conclua a impressão pendente antes de iniciar outra.');
      return;
    }
    const targets:PrintKind[]=kind==='both'?['label','sheet']:[kind];
    const id=++generation.current;
    const current=()=>mounted.current&&id===generation.current;
    setMessage('');
    let plan:Lot;
    try{plan=freeze();assertCurrent()}catch(e){setMessage((e as Error).message);return}
    const previousKeys=new Set(lastLot?.keys);
    const reprint=number!==undefined||targets.some(target=>plan[target]>0)||
      (kind!=='sheet'&&printable.some(p=>p.rows.some(r=>labelState(agenda[r.id])==='printed')))||
      (lastLot!==undefined&&targets.some(target=>lastLot[target]>0)&&printable.some(p=>previousKeys.has(p.key)));
    const base={id,key,plan,kind,day,printer:targets.map(target=>printers[target]).join(' + '),
      count:printable.length,reprint,individual:number};
    const progress=(value:string)=>{if(current())setPreview({...base,progress:value})};
    progress(kind==='label'?'Preparando etiquetas ZPL II…':'Preparando prévia…');
    try{
      const single=number===undefined?undefined:number-1;
      const pair=await prepareDispatch(org,kind,printable,current,progress,single);
      if(!current())return;
      plan=checkPagination(plan,pair.positions);
      const outputs=targets.map(target=>{
        const pages=target==='sheet'?pair.sheets:single===undefined?pair.labels:[pair.labels[single]];
        const documents=target==='sheet'?[]:single===undefined?pair.documents:[pair.documents[single]];
        const from=single!==undefined||plan[target]===pages.length?0:plan[target];
        if(!pages.length||from>=pages.length||target==='label'&&documents.length!==pages.length)
          throw Error('A paginação mudou. Confira a fila e inicie outro lote.');
        return {kind:target,from,pages,documents};
      });
      const {from,pages,documents}=outputs[0];
      const sheet=outputs.find(output=>output.kind==='sheet');
      const image=sheet?await pdfPreview(sheet.pages[sheet.from]):undefined;
      if(sheet&&!image)throw Error('Não foi possível gerar a prévia.');
      const extras=documents.slice(from);
      const declarations=extras.filter(d=>d?.kind==='declaration').length;
      const danfes=extras.filter(d=>d?.kind==='danfe').length;
      if(current())setPreview({...base,plan,from,total:pages.length,image,outputs,declarations,danfes,
        sheetFrom:sheet?.from,sheetTotal:sheet?.pages.length,progress:'',verified:true});
    }catch(error){
      if(current())setPreview({...base,progress:'',error:typeof error==='string'?error:
        error instanceof Error?error.message:'Não foi possível preparar a impressão.'});
    }
  }

  function settle(plan:Lot,manual=false){
    const job=plan.pending!;
    const final=job.final??(job.single!==undefined||job.end===(job.kind==='label'?plan.keys.length:plan.pagination?.length));
    const remaining=final?plan.remaining?.filter(kind=>kind!==job.kind):plan.remaining;
    const next={...plan,...(job.single===undefined?{[job.kind]:job.end}:{}),
      remaining:remaining?.length?remaining:undefined,uncertain:undefined,pending:undefined,
      jobs:[...(plan.jobs??[]),{...job,at:new Date().toISOString(),manual}]};
    return final&&!remaining?.length?archive(next):save(next);
  }
  function resolveJob(queued:boolean){
    if(!lot?.uncertain||busy||running.current||!window.confirm(queued?
      'Confirmou que o bloco inteiro entrou na fila do Windows?':'Confirmou que o bloco não entrou na fila? A próxima impressão exigirá nova confirmação.'))return;
    try{
      if(queued&&lot.pending)settle(lot,true);
      else save({...lot,uncertain:undefined,pending:undefined});
      setMessage(expected?'Conferência registrada. Nenhuma impressão foi iniciada.':'Conferência registrada. Lote encerrado.');
    }catch(e){setMessage((e as Error).message)}
  }
  async function confirmPrint(includeDanfe=true){
    if(!active||running.current||!preview?.verified||(preview.kind!=='label'&&!preview.image)||preview.id!==generation.current||
      !preview.outputs?.length||preview.key!==key||changed>=0||!loaded||JSON.stringify(preview.plan)!==JSON.stringify(lot))return;
    const {outputs,individual:single}=preview;
    running.current=true;
    const token=++generation.current;
    setPreview(undefined);
    setSending(true);
    setMessage('Verificando '+preview.printer+'…');
    try{
      assertCurrent();
      for(const {kind} of outputs)await printer(kind==='sheet'?'sheet_pdf':'label',[]);
      let next=preview.plan;
      for(const [index,output] of outputs.entries()){
        const {kind,from,pages}=output;
        const documents=output.documents.map(doc=>doc?.kind==='danfe'&&!includeDanfe?undefined:doc);
        const remaining=single===undefined?outputs.slice(index).map(item=>item.kind):undefined;
        for(let i=from;i<pages.length;){
          if(!mounted.current||token!==generation.current)return;
          const {end,chunk}=printChunk(pages,documents,i,batchSize(kind));
          next=save({...next,remaining,uncertain:kind,pending:{kind,from:i,end,single,final:end===pages.length}});
          setMessage(printers[kind]+' · '+(single?'posição '+position(single):'enviando '+(i+1)+' a '+end+' de '+pages.length));
          await printer(kind==='sheet'?'sheet_pdf':'label',chunk);
          next=settle(next);
          i=end;
        }
      }
      setMessage(preview.printer+' · '+(single?'Posição '+position(single):'Impressão')+' enviada à fila do Windows. Lote encerrado.');
    }catch(error){
      setMessage(typeof error==='string'?error:error instanceof Error?error.message:'Falha ao imprimir. Confira a fila do Windows.');
    }finally{running.current=false;setSending(false)}
  }
  async function downloadZpl(){
    if(running.current||disabled)return;
    running.current=true;
    const token=++generation.current;
    const current=()=>mounted.current&&token===generation.current;
    setSending(true);
    try{
      const plan=freeze();
      const {labels:pages,documents,positions}=await prepareDispatch(org,'label',printable,current,setMessage);
      if(!current())return;
      assertCurrent();
      checkPagination(plan,positions);
      const file=new Blob(pages.flatMap((page,i)=>{
        const extra=documents[i]?.page;
        return extra?[zplBytes(page),'\r\n',zplBytes(extra),'\r\n']:[zplBytes(page),'\r\n'];
      }),{type:'application/octet-stream'});
      const url=URL.createObjectURL(file);
      const link=document.createElement('a');
      link.href=url;
      link.download='Etiquetas-'+day+'.zpl';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(URL.revokeObjectURL.bind(URL,url),60000);
      setMessage('Arquivo ZPL II gerado para '+pages.length+' envio(s). Nenhuma impressão solicitada.');
    }catch(error){
      setMessage(error instanceof Error?error.message:'Falha ao baixar o lote ZPL II.');
    }finally{running.current=false;setSending(false)}
  }
  return {...plan,positions,tablePositions,groups,lot,lastLot,reopen,downloadZpl,hint,disabled:disabled||!!lot?.uncertain,busy,message,print,preview,
    cancelPreview,confirmPrint,clear,loaded,individual,setIndividual,resolveJob};
}
