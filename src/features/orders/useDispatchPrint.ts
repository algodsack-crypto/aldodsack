import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { labelState, type Order, type AgendaResult, type LabelState } from './dispatchAgenda';
import { rankDispatch, type DispatchItem, type PrintKind, type PrintLot } from './dispatchPlan';
import type { DispatchPreviewData } from './DispatchPreview';
import { labelPreview, printPages, printer } from './dispatchPrint';
import { checkUniqueLabels,zplBytes } from './zpl';
import { fiscalRead } from './useFiscalPoll';

type Preview = DispatchPreviewData & { id:number; snapshot:string; pages?:string[] };
const zebraBatchSize=50;
const maxZplBase64=40*1024*1024; // Same bound as the native RAW command.
const printers={label:'Zebra ZD220',sheet:'Brother DCP-T530DW'};
const storageKey=(org:string,day:string)=>'dispatch-v1/'+org+'/'+day;
function savedLot(key:string):PrintLot|undefined{
  try{
    const saved=JSON.parse(localStorage.getItem(key)??'null');
    if(Array.isArray(saved?.keys)&&saved.keys.length&&saved.keys.every((k:unknown)=>typeof k==='string')&&
      [saved.sheet,saved.label].every(n=>Number.isSafeInteger(n)&&n>=0))return saved;
  }catch{ /* An unavailable store will block printing before the first job. */ }
}

export function useDispatchPrint(org:string,day:string,rows:Order[],agenda:Record<string,AgendaResult>,
  query:string,filter:LabelState|'',selected:string[],revision:Order[],active=true){
  const key=storageKey(org,day);
  const [lots,setLots]=useState<Record<string,PrintLot|undefined>>({});
  const lot=useMemo(()=>lots[key]??savedLot(key),[lots,key]);
  const [reverse,setReverse]=useState(false);
  const [sending,setSending]=useState(false);
  const [preview,setPreview]=useState<Preview>();
  const generation=useRef(0);
  const busy=sending||!!preview;
  const [message,setMessage]=useState('');
  const running=useRef(false),mounted=useRef(false);
  const [products,setProducts]=useState<{scope:string;revision:Order[];items:DispatchItem[];failed?:boolean}>();
  const ids=rows.filter(row=>agenda[row.id]?.shipmentId||row.shipment_id).map(row=>row.id).sort().join(',');
  const scope=key+'/'+ids;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
  useEffect(()=>{setMessage('')},[key]);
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
  const candidates=selected.length?matches:parcels.filter(p=>p.ready&&(!filter||p.rows.some(r=>labelState(agenda[r.id])===filter)));
  // One position per shipment, shared by the table, ZPL, preview and A4.
  const byKey=new Map(parcels.map(p=>[p.key,p]));
  const included=lot?lot.keys.flatMap(key=>byKey.get(key)??[]):candidates;
  const printable=included.map((p,i)=>({...p,number:i+1}));
  const members=printable.map(p=>p.rows.map(row=>row.external_order_id).sort());
  const stale=loaded&&lot&&(lot.keys.some((id,i)=>printable[i]?.key!==id||!printable[i]?.ready)||
    new Set(lot.keys).size!==lot.keys.length||
    (lot.members!==undefined&&JSON.stringify(members)!==JSON.stringify(lot.members)));
  const positions=new Map((lot?.keys??printable.map(p=>p.key)).map((key,i)=>[key,i+1]));
  function fixedLot():PrintLot{
    return lot?{...lot,members}:{keys:printable.map(p=>p.key),members,label:0,sheet:0,reverse};
  }
  const disabled=busy||!loaded||!printable.length||!!stale||
    (!lot&&((!!query.trim()&&!selected.length)||selected.some(id=>!matches.some(p=>p.rows.some(r=>r.id===id)))));
  const hint=stale?'Um envio do lote mudou. Confira a fila antes de iniciar outro lote.':
    !ids?(lot?'Nenhum envio do lote permanece neste dia.':''):!loaded?'Organizando produtos…':products.failed?'Falha ao consultar produtos. Atualize a fila.':
    lot?'Lote fixo · '+lot.keys.length+' envios · Zebra '+lot.label+' envio(s) em ZPL II na fila · Brother '+lot.sheet+' página(s) na fila':
    query.trim()&&!selected.length?'Selecione os pedidos da busca para imprimir.':
    (selected.length?'Seleção':'Impressão em massa')+' · '+printable.length+' de '+parcels.length+' envios do dia prontos e incluídos';
  let expected=lot;
  function save(next:PrintLot){
    if(JSON.stringify(savedLot(key))!==JSON.stringify(expected))throw Error('O lote mudou neste computador. Reabra a fila antes de imprimir.');
    try{localStorage.setItem(key,JSON.stringify(next))}
    catch{throw Error('Não foi possível salvar o lote neste computador. Confira a fila do Windows.')}
    expected=next;
    setLots(previous=>({...previous,[key]:next}));
  }
  function clear(){
    if(busy||running.current||!window.confirm('Encerrar o lote fixo? A ordem pode mudar no próximo lote. Confira se já enviou as etiquetas e as folhas às impressoras.'))return;
    localStorage.removeItem(key);
    setLots(previous=>({...previous,[key]:undefined}));
    setMessage('');
  }
  // Keep the confirmed order and the displayed page together, including after a partial job.
  function fingerprint(){return JSON.stringify([key,lot,reverse,printable.map(p=>[
    p.key,p.shipment,p.ready,p.units,p.product,p.rows.map(row=>row.id),
  ])])}
  const snapshot=preview?fingerprint():undefined;
  function cancelPreview(){
    if(running.current)return;
    generation.current++;
    setPreview(undefined);
  }
  useEffect(()=>{
    if(preview&&(!active||preview.snapshot!==snapshot)){
      cancelPreview();
      if(active)setMessage('A fila mudou. Confira os envios e abra uma nova prévia.');
    }
  },[preview,snapshot,active]);

  async function print(kind:PrintKind){
    if(running.current||disabled)return;
    const id=++generation.current;
    const current=()=>mounted.current&&id===generation.current;
    const reprint=!!lot?.[kind]||lot?.uncertain===kind||kind==='label'&&!lot&&
      printable.some(p=>p.rows.some(r=>labelState(agenda[r.id])==='printed'));
    const base={id,kind,day,printer:printers[kind],count:printable.length,reprint,snapshot:fingerprint()};
    setMessage('');
    const progress=(value:string)=>{if(current())setPreview({...base,progress:value})};
    progress('Preparando prévia…');
    try{
      const offset=lot?.[kind]??0;
      const first=offset===printable.length?0:offset;
      // Downloading labels can affect marketplace status. Fetch only the one being previewed.
      const requested=kind==='label'?printable.slice(first,first+1):printable;
      const {pages,previewPdf}=await printPages(org,kind,requested,current,progress,true);
      if(!current())return;
      const total=kind==='label'?printable.length:pages.length;
      const from=offset===total?0:offset;
      if(!pages.length||from>=total)throw Error('A paginação mudou. Confira a fila e inicie outro lote.');
      if(kind==='sheet'&&(lot?.reverse??reverse))pages.reverse();
      const image=kind==='label'?await labelPreview(previewPdf!):pages[from];
      if(!image)throw Error('Não foi possível gerar a prévia.');
      if(current())setPreview({...base,from,total,image,pages,progress:''});
    }catch(error){
      if(current())setPreview({...base,progress:'',error:typeof error==='string'?error:
        error instanceof Error?error.message:'Não foi possível preparar a prévia.'});
    }
  }

  async function confirmPrint(){
    if(!active||running.current||!preview?.image||preview.id!==generation.current||!preview.pages||preview.from===undefined||
      !preview.total||preview.snapshot!==snapshot)return;
    const {kind,from,total,pages}=preview;
    running.current=true;
    generation.current++;
    setPreview(undefined);
    setSending(true);
    setMessage('Verificando '+printers[kind]+'…');
    try{
      await printer(kind,[]);
      let next=fixedLot();
      if(!mounted.current)return;
      // Stream bounded batches. Only the first label was fetched with a visual reference.
      const size=kind==='label'?zebraBatchSize:10;
      const seen=new Set<string>();
      for(let i=from;i<total&&mounted.current;i+=size){
        const end=Math.min(i+size,total);
        let chunk:string[];
        if(kind==='sheet')chunk=pages.slice(i,end);
        else{
          chunk=i===from?[pages[0]]:[];
          const remaining=printable.slice(i+chunk.length,end);
          if(remaining.length){
            const result=await printPages(org,kind,remaining,()=>mounted.current,setMessage);
            chunk.push(...result.pages);
          }
        }
        if(!mounted.current)return;
        if(chunk.length!==end-i)throw Error('Lote incompleto. Confira os envios antes de imprimir.');
        if(kind==='label')await checkUniqueLabels(chunk,seen);
        // Very large ZPL files may hit the IPC byte limit before 50 shipments.
        for(let start=0;start<chunk.length&&mounted.current;){
          let stop=chunk.length;
          if(kind==='label'){
            let bytes=0;
            stop=start;
            while(stop<chunk.length&&bytes+chunk[stop].length<=maxZplBase64)bytes+=chunk[stop++].length;
            if(stop===start)throw Error('Arquivo ZPL II acima do limite de impressão.');
          }
          next={...next,[kind]:i+start,uncertain:kind};
          save(next);
          setMessage(printers[kind]+' · enviando '+(kind==='label'?'etiquetas ZPL II ':'páginas ')+(i+start+1)+' a '+(i+stop)+' de '+total);
          await printer(kind,chunk.slice(start,stop));
          next={...next,[kind]:i+stop,uncertain:undefined};
          save(next);
          start=stop;
        }
      }
      const unit=kind==='label'?(total-from===1?'envio em ZPL II':'envios em ZPL II'):(total-from===1?'página':'páginas');
      setMessage(printers[kind]+' · '+(total-from)+' '+unit+' na fila de impressão.');
    }catch(error){
      setMessage(typeof error==='string'?error:error instanceof Error?error.message:'Falha ao imprimir. Confira a fila do Windows.');
    }finally{running.current=false;setSending(false)}
  }
  async function downloadZpl(){
    if(!active||running.current||disabled)return;
    running.current=true;
    setSending(true);
    try{
      const {pages}=await printPages(org,'label',printable,()=>mounted.current,setMessage);
      if(!mounted.current)return;
      if(pages.length!==printable.length)throw Error('Lote ZPL II incompleto.');
      await checkUniqueLabels(pages);
      if(!mounted.current)return;
      const file=new Blob(pages.flatMap(page=>[zplBytes(page),'\r\n']),{type:'application/octet-stream'});
      save(fixedLot());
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
  return {...plan,positions,lot,downloadZpl,reverse:lot?.reverse??reverse,setReverse,hint,disabled,busy,message,print,preview,cancelPreview,confirmPrint,clear,loaded};
}
