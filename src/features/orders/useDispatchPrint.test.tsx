import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
// @ts-ignore jsdom needs Web Crypto from Node. The frontend config omits Node types.
import {webcrypto} from 'node:crypto';
import {useDispatchPrint} from './useDispatchPrint';
import type {AgendaResult,Order} from './dispatchAgenda';

const {printer,printPages,rpc,labelPreview}=vi.hoisted(()=>({labelPreview:vi.fn(async (pdf:string)=>"png:"+pdf),printer:vi.fn(),printPages:vi.fn(),rpc:vi.fn()}));
vi.mock('./dispatchPrint',()=>({printer,printPages,labelPreview}));
vi.mock('../../lib/supabase',()=>({supabase:{rpc}}));
beforeEach(()=>{vi.stubGlobal("crypto",webcrypto)});
afterEach(()=>{vi.unstubAllGlobals();cleanup();localStorage.clear();vi.restoreAllMocks();printer.mockReset();printPages.mockReset();rpc.mockReset()});

const agenda:Record<string,AgendaResult>={};
const rows:Order[]=Array.from({length:287},(_,i)=>{
  const id=String(i+1);
  agenda[id]={orders:[id],dispatchAt:null,labelAt:null,shipmentId:id,shipmentStatus:'ready_to_ship',shipmentSubstatus:'ready_to_print'};
  return {id,external_order_id:id,status:'paid',channel:'ML',marketplace_account_id:'a'};
});

it('imprime todas as páginas, mantém os 286 envios entre cliques e exclui uma nova venda até encerrar',async()=>{
  vi.spyOn(window,'confirm').mockReturnValue(true);
  rpc.mockImplementation(async(_name,{order_ids})=>({data:order_ids.map((id:string)=>({
    order_id:id,product_key:Number(id)%2?'A':'B',title:'Teste',quantity:1}))}));
  const sheets=Array.from({length:34},(_,i)=>'página '+(i+1));
  printer.mockResolvedValue(undefined);
  printPages.mockImplementation(async(_org,kind,list)=>({pages:kind==='label'?list.map((p:{key:string})=>p.key):[...sheets],previewPdf:'referência'}));
  const {result,rerender}=renderHook(({data})=>useDispatchPrint('org','2026-12-28',data,agenda,'','',[],data),
    {initialProps:{data:rows.slice(0,286)}});
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  await act(()=>result.current.print('label'));
  expect(printPages.mock.calls[0][2]).toHaveLength(1);
  expect(result.current.preview?.image).toBe('png:referência');
  expect(printer).not.toHaveBeenCalled();
  expect(result.current.lot).toBeUndefined();
  await act(()=>result.current.confirmPrint());
  expect(printer.mock.calls.map(([,pages])=>pages.length)).toEqual([0,50,50,50,50,50,36]);
  expect(result.current.lot?.label).toBe(286);
  expect(result.current.message).toContain('286 envios em ZPL II');
  rerender({data:rows});
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  await act(()=>result.current.print('sheet'));
  expect(result.current.preview?.image).toBe('página 1');
  expect(printer.mock.calls.flatMap(call=>call[1])).toEqual(printPages.mock.calls.at(-1)![2].map((p:{key:string})=>p.key));
  await act(()=>result.current.confirmPrint());
  expect(result.current.lot?.sheet).toBe(34);
  expect(printer.mock.calls.filter(([kind])=>kind==='sheet').flatMap(call=>call[1])).toEqual(sheets);
  act(()=>result.current.clear());
  expect(result.current.lot).toBeUndefined();
  expect(result.current.parcels).toHaveLength(287);
});

function prepare(day='2026-12-28'){
  rpc.mockImplementation(async(_name,{order_ids})=>({data:order_ids.map((id:string)=>({
    order_id:id,product_key:'A',title:'Produto',quantity:1}))}));
  const data=rows.slice(0,3);
  return renderHook(({date})=>useDispatchPrint('org',date,data,agenda,'','',[],data),{initialProps:{date:day}});
}

it('mostra exatamente a primeira folha na ordem invertida e cancela sem fixar lote',async()=>{
  printPages.mockResolvedValue({pages:['início','fim']});
  const {result}=prepare();
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  act(()=>result.current.setReverse(true));
  await act(()=>result.current.print('sheet'));
  expect(result.current.preview).toMatchObject({image:'fim',total:2,from:0});
  act(()=>result.current.cancelPreview());
  await act(()=>result.current.confirmPrint());
  expect(printer).not.toHaveBeenCalled();
  expect(result.current.preview).toBeUndefined();
  expect(localStorage.length).toBe(0);
});

it('retoma a partir da etiqueta da prévia uma única vez e preserva o aviso',async()=>{
  const {result}=prepare();
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  const keys=result.current.parcels.map(parcel=>parcel.key);
  localStorage.setItem('dispatch-v1/org/2026-12-29',JSON.stringify({keys,label:1,sheet:0,reverse:false}));
  const second=prepare('2026-12-29');
  await waitFor(()=>expect(second.result.current.disabled).toBe(false));
  printPages.mockImplementation(async(_org,_kind,list)=>({pages:list.map((p:{key:string})=>p.key),previewPdf:'PDF-'+list[0].key}));
  await act(()=>second.result.current.print('label'));
  expect(second.result.current.preview).toMatchObject({reprint:true,from:1,image:'png:PDF-'+keys[1]});
  await act(async()=>{await Promise.all([second.result.current.confirmPrint(),second.result.current.confirmPrint()])});
  expect(printer.mock.calls).toEqual([['label',[]],['label',keys.slice(1)]]);
  expect(second.result.current.lot?.label).toBe(3);
});

it('descarta a resposta de uma prévia cancelada e bloqueia lote de outro dia',async()=>{
  const {result,rerender}=prepare();
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  let resolve!:(data:{pages:string[]})=>void;
  printPages.mockReturnValueOnce(new Promise<{pages:string[]}>(r=>{resolve=r})).mockResolvedValue({pages:['nova']});
  let task!:Promise<void>;
  act(()=>{task=result.current.print('sheet')});
  act(()=>result.current.cancelPreview());
  await act(()=>result.current.print('sheet'));
  await act(async()=>{resolve({pages:['antiga']});await task});
  expect(result.current.preview?.image).toBe('nova');
  rerender({date:'2026-12-30'});
  await act(()=>result.current.confirmPrint());
  expect(result.current.preview).toBeUndefined();
  expect(printer).not.toHaveBeenCalled();
});

it('bloqueia a impressão se a imagem da etiqueta falhar',async()=>{
  const {result}=prepare();
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  printPages.mockResolvedValue({pages:['zpl'],previewPdf:'pdf'});
  labelPreview.mockRejectedValueOnce(new Error('PDF inválido'));
  await act(()=>result.current.print('label'));
  expect(result.current.preview?.error).toContain('PDF inválido');
  await act(()=>result.current.confirmPrint());
  expect(printer).not.toHaveBeenCalled();
});

it('baixa o lote da Zebra como .zpl sem imprimir nem marcar progresso',async()=>{
  const {result}=prepare();
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  const labels=['A','B','C'].map(id=>btoa('^XA^FD'+id+'^FS^XZ'));
  printPages.mockResolvedValue({pages:labels});
  const create=vi.fn(()=> 'blob:zpl');
  vi.stubGlobal('URL',class extends URL {static createObjectURL=create; static revokeObjectURL=vi.fn()});
  const links:string[]=[];
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){links.push(this.download)});
  try{
    await act(()=>result.current.downloadZpl());
    expect(links).toEqual(['Etiquetas-2026-12-28.zpl']);
    expect(create).toHaveBeenCalledWith(expect.any(Blob));
    expect(printer).not.toHaveBeenCalled();
    expect(result.current.lot).toMatchObject({keys:result.current.parcels.map(p=>p.key),label:0,sheet:0});
  }finally{vi.unstubAllGlobals()}
});

it.each(['label','sheet'] as const)('mantém o envio final 7555 em 13º nos dois destinos, começando por %s',async first=>{
  const data=rows.slice(0,36);
  const selected=data.slice(3).map(row=>row.id);
  const states={...agenda,'16':{...agenda['16'],shipmentId:'7555'}};
  const order=selected.map(id=>id==='16'?'7555':id);
  rpc.mockImplementation(async(_name,{order_ids})=>({data:order_ids.map((id:string)=>({
    order_id:id,product_key:'item-'+id,title:'Produto',quantity:1}))}));
  printPages.mockImplementation(async(_org,kind,list)=>({
    pages:kind==='label'?list.map((p:{shipment:string})=>p.shipment):['A4'],previewPdf:'referência'}));
  const initial=renderHook(()=>useDispatchPrint('org','dia',data,states,'','',selected,data));
  await waitFor(()=>expect(initial.result.current.disabled).toBe(false));
  expect(initial.result.current.positions.get('a:shipment:7555')).toBe(13);
  await act(()=>initial.result.current.print(first));
  await act(()=>initial.result.current.confirmPrint());
  initial.unmount();
  const changed=[...data].reverse();
  const next=renderHook(()=>useDispatchPrint('org','dia',changed,states,'','',[],changed));
  await waitFor(()=>expect(next.result.current.disabled).toBe(false));
  expect(next.result.current.positions.get('a:shipment:7555')).toBe(13);
  await act(()=>next.result.current.print(first==='label'?'sheet':'label'));
  await act(()=>next.result.current.confirmPrint());
  const sheets=printPages.mock.calls.find(([,kind])=>kind==='sheet')![2];
  expect(sheets.map((p:{shipment:string;number:number})=>[p.number,p.shipment])).toEqual(order.map((id,i)=>[i+1,id]));
  expect(printer.mock.calls.filter(([kind,pages])=>kind==='label'&&pages.length)).toEqual([['label',order]]);
});

it.each([50,51,101])('divide %i envios sem perder a posição na virada de bloco',async count=>{
  const data=rows.slice(0,count);
  rpc.mockImplementation(async(_name,{order_ids})=>({data:order_ids.map((id:string)=>({
    order_id:id,product_key:'A',title:'Produto',quantity:1}))}));
  printPages.mockImplementation(async(_org,_kind,list)=>({pages:list.map((p:{number:number})=>String(p.number)),previewPdf:'pdf'}));
  const {result}=renderHook(()=>useDispatchPrint('org','dia',data,agenda,'','',[],data));
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  await act(()=>result.current.print('label'));
  await act(()=>result.current.confirmPrint());
  const jobs=printer.mock.calls.slice(1).map(([,pages])=>pages);
  const expected=data.map(row=>row.id);
  expect(jobs).toEqual([expected.slice(0,50),expected.slice(50,100),expected.slice(100)].filter(group=>group.length));
});

it('bloqueia o segundo destino se os pedidos do pacote mudarem',async()=>{
  const {result}=prepare();
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  printPages.mockResolvedValue({pages:['folha']});
  await act(()=>result.current.print('sheet'));
  await act(()=>result.current.confirmPrint());
  const changed=rows.slice(0,3).map(row=>({...row,external_order_id:row.id+'9'}));
  const next=renderHook(()=>useDispatchPrint('org','2026-12-28',changed,agenda,'','',[],changed));
  await waitFor(()=>expect(next.result.current.hint).toContain('Um envio do lote mudou'));
  expect(next.result.current.disabled).toBe(true);
});

it('interrompe o próximo bloco se o provedor repetir uma etiqueta do primeiro',async()=>{
  const data=rows.slice(0,51);
  rpc.mockImplementation(async(_name,{order_ids})=>({data:order_ids.map((id:string)=>({
    order_id:id,product_key:'A',title:'Produto',quantity:1}))}));
  printPages.mockImplementation(async(_org,_kind,list)=>({pages:list.map((p:{number:number})=>String(p.number===51?13:p.number)),previewPdf:'pdf'}));
  const {result}=renderHook(()=>useDispatchPrint('org','dia',data,agenda,'','',[],data));
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  await act(()=>result.current.print('label'));
  await act(()=>result.current.confirmPrint());
  expect(result.current.message).toContain('Etiqueta repetida');
  expect(result.current.lot?.label).toBe(50);
  expect(printer.mock.calls.map(([,pages])=>pages.length)).toEqual([0,50]);
});
