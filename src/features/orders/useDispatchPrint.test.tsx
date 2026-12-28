import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {useDispatchPrint} from './useDispatchPrint';
import type {AgendaResult,Order} from './dispatchAgenda';

const {printer,printPages,rpc,labelPreview}=vi.hoisted(()=>({labelPreview:vi.fn(async (pdf:string)=>"png:"+pdf),printer:vi.fn(),printPages:vi.fn(),rpc:vi.fn()}));
vi.mock('./dispatchPrint',()=>({printer,printPages,labelPreview}));
vi.mock('../../lib/supabase',()=>({supabase:{rpc}}));
afterEach(()=>{cleanup();localStorage.clear();vi.restoreAllMocks();printer.mockReset();printPages.mockReset();rpc.mockReset()});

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
  printPages.mockImplementation(async(_org,kind,list)=>kind==='label'?list.map((p:{key:string})=>p.key):[...sheets]);
  const {result,rerender}=renderHook(({data})=>useDispatchPrint('org','2026-12-28',data,agenda,'','',[],data),
    {initialProps:{data:rows.slice(0,286)}});
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  await act(()=>result.current.print('label'));
  expect(printPages.mock.calls[0][2]).toHaveLength(1);
  expect(result.current.preview?.image).toBe('png:'+printPages.mock.calls[0][2][0].key);
  expect(printer).not.toHaveBeenCalled();
  expect(result.current.lot).toBeUndefined();
  await act(()=>result.current.confirmPrint());
  expect(printer).toHaveBeenCalledTimes(16);
  expect(printer.mock.calls.at(-1)?.[1]).toHaveLength(6);
  expect(result.current.lot?.label).toBe(286);
  expect(result.current.message).toContain('286 PDFs');
  rerender({data:rows});
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  await act(()=>result.current.print('sheet'));
  expect(result.current.preview?.image).toBe('página 1');
  expect(printer.mock.calls.flatMap(call=>call[1])).toEqual(printPages.mock.calls[2][2].map((p:{key:string})=>p.key));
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
  printPages.mockResolvedValue(['início','fim']);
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
  printPages.mockImplementation(async(_org,_kind,list)=>list.map((p:{key:string})=>p.key));
  await act(()=>second.result.current.print('label'));
  expect(second.result.current.preview).toMatchObject({reprint:true,from:1,image:'png:'+keys[1]});
  await act(async()=>{await Promise.all([second.result.current.confirmPrint(),second.result.current.confirmPrint()])});
  expect(printer.mock.calls).toEqual([['label',[]],['label',keys.slice(1)]]);
  expect(second.result.current.lot?.label).toBe(3);
});

it('descarta a resposta de uma prévia cancelada e bloqueia lote de outro dia',async()=>{
  const {result,rerender}=prepare();
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  let resolve!:(data:string[])=>void;
  printPages.mockReturnValueOnce(new Promise<string[]>(r=>{resolve=r})).mockResolvedValue(['nova']);
  let task!:Promise<void>;
  act(()=>{task=result.current.print('sheet')});
  act(()=>result.current.cancelPreview());
  await act(()=>result.current.print('sheet'));
  await act(async()=>{resolve(['antiga']);await task});
  expect(result.current.preview?.image).toBe('nova');
  rerender({date:'2026-12-30'});
  await act(()=>result.current.confirmPrint());
  expect(result.current.preview).toBeUndefined();
  expect(printer).not.toHaveBeenCalled();
});

it('bloqueia a impressão se a imagem da etiqueta falhar',async()=>{
  const {result}=prepare();
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  printPages.mockResolvedValue(['pdf']);
  labelPreview.mockRejectedValueOnce(new Error('PDF inválido'));
  await act(()=>result.current.print('label'));
  expect(result.current.preview?.error).toContain('PDF inválido');
  await act(()=>result.current.confirmPrint());
  expect(printer).not.toHaveBeenCalled();
});
