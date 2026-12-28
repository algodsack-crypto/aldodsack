import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {useDispatchPrint} from './useDispatchPrint';
import type {AgendaResult,Order} from './dispatchAgenda';

const {printer,printPages,rpc}=vi.hoisted(()=>({printer:vi.fn(),printPages:vi.fn(),rpc:vi.fn()}));
vi.mock('./dispatchPrint',()=>({printer,printPages}));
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
  printer.mockResolvedValue(undefined);
  printPages.mockImplementation(async(_org,kind,list)=>kind==='label'?list.map((p:{key:string})=>p.key):['página 1','página 2']);
  const {result,rerender}=renderHook(({data})=>useDispatchPrint('org','2026-12-28',data,agenda,'','',[],data),
    {initialProps:{data:rows.slice(0,286)}});
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  await act(()=>result.current.print('label'));
  expect(printer).toHaveBeenCalledTimes(16);
  expect(printer.mock.calls.at(-1)?.[1]).toHaveLength(6);
  expect(result.current.lot?.label).toBe(286);
  rerender({data:rows});
  await waitFor(()=>expect(result.current.disabled).toBe(false));
  await act(()=>result.current.print('sheet'));
  expect(printPages.mock.calls[0][2].map((p:{key:string})=>p.key))
    .toEqual(printPages.mock.calls[1][2].map((p:{key:string})=>p.key));
  expect(result.current.lot?.sheet).toBe(2);
  expect(printer.mock.calls.at(-1)).toEqual(['sheet',['página 1','página 2']]);
  act(()=>result.current.clear());
  expect(result.current.lot).toBeUndefined();
  expect(result.current.parcels).toHaveLength(287);
});
