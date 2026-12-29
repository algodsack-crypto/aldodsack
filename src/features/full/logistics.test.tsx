import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import Logistics from './Logistics';
import { newBox, pack, receipt, scanItem, suggested } from './shipmentPlan';
import type { Item, Shipment } from './types';

const rpc=vi.hoisted(()=>vi.fn());
vi.mock('../../lib/supabase',()=>({supabase:{rpc,auth:{
  onAuthStateChange:(fn:Function)=>{
    fn('INITIAL_SESSION',{user:{id:'operador-1'}});
    return {data:{subscription:{unsubscribe:vi.fn()}}};
  },
}}}));
vi.mock('../orders/dispatchPrint',()=>({printer:vi.fn()}));

const item:Item={
  id:'MLB1:',mlb:'MLB1',variant:'',title:'Livro',sku:'A1',barcode:'0012',inventory:'INV1',details:{},
  variation:'',local:8,available:1,restricted:false,send:6,suggested:6,planned:0,transit:0,
  photo:null,total:null,unavailable:null,observed:null,cost:null,urgency:null,history:[],daily:null,
  coverage:null,trend:null,need:null,reason:'',risk:'',
};
const second={...item,id:'MLB2:3',mlb:'MLB2',variant:'3',sku:'B2',barcode:'0023',inventory:'INV2',send:null};
const box={code:'CX-01',weight:2.5,length:30,width:25,height:12};
const line={id:item.id,box:box.code,qty:3,checked:0,received:0};
const at='2026-12-10T12:00:00Z';
const shipment:Shipment={
  id:'s1',reference:'REF-1',status:'preparing',center:'SP',appointment:'2026-12-15T10:00',created:at,
  boxes:[box],lines:[line],history:[{at,status:'preparing',actor:'operador-2'}],
};
const refresh=vi.fn(),go=vi.fn();
const props:ComponentProps<typeof Logistics>={
  section:'shipments',org:'org',account:'ml',items:[item,second],shipments:[shipment],manage:true,go,refresh,
};
const button=(name:string)=>screen.getByRole('button',{name});
const click=(name:string)=>fireEvent.click(button(name));
const change=(label:string|RegExp,value:string)=>fireEvent.change(screen.getByLabelText(label),{target:{value}});
const confirm=()=>fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:'Confirmar'}));
beforeEach(()=>{sessionStorage.clear();vi.resetAllMocks();});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

it('completa sugestões apenas uma vez, reparte por caixa e bloqueia inconsistências',()=>{
  const one={box,quantities:{[item.id]:2}};
  const two={box:{...box,code:'CX-02'},quantities:{}};
  const items=[item,second,{...item,id:'blocked',restricted:true},{...item,id:'fiscal',details:{noFiscalCoverage:1}}];
  two.quantities=suggested(items,[one,two],1);
  expect(two.quantities).toEqual({[item.id]:4});
  expect(suggested(items,[one,two],1)).toEqual(two.quantities);
  expect(pack([one,two],items).lines).toEqual([{...line,qty:2},{...line,box:'CX-02',qty:4}]);
  expect(()=>pack([one,one],items)).toThrow(/exclusivo/);
  expect(()=>pack([newBox(1)],items)).toThrow(/medidas/);
  expect(()=>pack([{box,quantities:{}}],items)).toThrow(/produto/);
  for(const qty of [-1,0,1.1,NaN,7]){
    expect(()=>pack([one,{...two,quantities:{[item.id]:qty}}],items)).toThrow();
  }
  for(const patch of [{restricted:true},{inventory:null},{local:null},{details:{noFiscalCoverage:1}}]){
    expect(()=>pack([one],[{...item,...patch}])).toThrow();
  }
});

it('salva somente o contrato create, com quantidades manuais e sugeridas',async()=>{
  rpc.mockImplementation(async(_name,{payload})=>({data:{...shipment,...payload,status:'draft'}}));
  render(<Logistics {...props} section="new"/>);
  click('Salvar rascunho');
  expect(screen.getByRole('alert').textContent).toMatch(/medidas/);
  expect(rpc).not.toHaveBeenCalled();
  change('Peso (kg)','2.5');change('Comprimento (cm)','30');change('Largura (cm)','25');change('Altura (cm)','12');
  change('Referência ML','R-99');change('Centro de distribuição','MG');change('Data e hora agendadas','2026-12-11T18:00');
  change(/Quantidade de B2/,'1');
  click('Aplicar todas as sugestões');
  click('Salvar rascunho');
  await waitFor(()=>expect(go).toHaveBeenCalledWith('shipments'));
  expect(rpc).toHaveBeenCalledWith('full_shipment_action',{org_id:'org',account_id:'ml',command:'create',
    payload:{id:expect.stringMatching(/^[0-9a-f-]{36}$/),reference:'R-99',center:'MG',appointment:'2026-12-11T18:00',
      boxes:[box],lines:[{...line,id:second.id,qty:1},{...line,qty:6}]}});
  expect(refresh).toHaveBeenCalledOnce();
});

it.each([['draft','Confirmar preparação','preparing'],['ready','Marcar em trânsito','transit'],
  ['scheduled','Cancelar remessa','cancelled']])('exige confirmação explícita em %s',async(status,action,next)=>{
  const s={...shipment,status,lines:[{...line,checked:status==='ready'?3:0}]};
  rpc.mockResolvedValue({data:{...s,status:next,history:[...s.history,{at,status:next,actor:'operador-1'}]}});
  render(<Logistics {...props} shipments={[s]}/>);
  expect(screen.getByText(/Operador operador-2/)).toBeTruthy();
  click(action);
  expect(rpc).not.toHaveBeenCalled();
  click('Voltar');
  expect(rpc).not.toHaveBeenCalled();
  click(action);confirm();
  await waitFor(()=>expect(refresh).toHaveBeenCalledOnce());
  expect(rpc.mock.calls[0][1]).toMatchObject({command:'status',payload:{id:'s1',status:next}});
  expect(screen.getByText(/Operador operador-1/)).toBeTruthy();
});

it('exige dados do agendamento e conferência integral antes de despachar',()=>{
  const view=render(<Logistics {...props} shipments={[{...shipment,status:'awaiting',center:''}]}/>);
  click('Confirmar agendamento');
  expect(screen.getByRole('alert').textContent).toMatch(/referência ML/);
  view.rerender(<Logistics {...props} shipments={[{...shipment,status:'scheduled'}]}/>);
  click('Marcar como pronta');
  expect(screen.getByRole('alert').textContent).toMatch(/leitura/);
  expect(rpc).not.toHaveBeenCalled();
});

it('preserva seleção para impressão e conferência, isolada por conta e sem escrita na consulta',()=>{
  const p={...props,shipments:[shipment,{...shipment,id:'s2',reference:'REF-2'}],manage:false};
  const view=render(<Logistics {...p}/>);
  change('Remessa','s2');click('Imprimir');
  expect(go).toHaveBeenCalledWith('print');
  view.rerender(<Logistics {...p} section="print"/>);
  expect(screen.getByRole('region',{name:'Impressão FULL'})).toBeTruthy();
  expect((screen.getByLabelText('Remessa') as HTMLSelectElement).value).toBe('s2');
  view.unmount();
  const next=render(<Logistics {...p} section="check"/>);
  expect((screen.getByLabelText('Remessa') as HTMLSelectElement).value).toBe('s2');
  expect(screen.queryByRole('textbox')).toBeNull();
  next.rerender(<Logistics {...p} account="outro"/>);
  expect((screen.getByLabelText('Remessa') as HTMLSelectElement).value).toBe('s1');
  expect(screen.queryByText('Cancelar remessa')).toBeNull();
  expect(rpc).not.toHaveBeenCalled();
});

it('rejeita ambiguidade inclusive entre campos, caixa incorreta e quantidade excedida',()=>{
  for(const code of [' a1 ','0012','inv1'])expect(scanItem(code,box.code,shipment,[item,second])).toBe(item);
  expect(()=>scanItem('A1',box.code,shipment,[item,{...second,barcode:'A1'}])).toThrow(/ambíguo/);
  expect(()=>scanItem('B2',box.code,shipment,[item,second])).toThrow(/fora da caixa/);
  expect(()=>scanItem('A1','CX-02',shipment,[item])).toThrow(/fora da caixa/);
  expect(()=>scanItem('A1',box.code,{...shipment,lines:[{...line,checked:3}]},[item])).toThrow(/já conferida/);
});

it('Enter registra por caixa, reutiliza token após falha e mostra operador, progresso e sinal sonoro',async()=>{
  const beep=vi.fn();
  vi.stubGlobal('AudioContext',class {
    createOscillator(){return {frequency:{value:0},connect:()=>({connect:vi.fn()}),start:beep,stop:vi.fn()};}
    createGain(){return {gain:{value:0}};}
    close(){}
  });
  rpc.mockRejectedValueOnce(Error('privado')).mockResolvedValueOnce({data:{...shipment,lines:[{...line,checked:1}]}});
  render(<Logistics {...props} section="check"/>);
  const field=screen.getByLabelText(/SKU, código/);
  const scan=()=>{fireEvent.change(field,{target:{value:'0012'}});fireEvent.keyDown(field,{key:'Enter'});};
  scan();
  await screen.findByText(/Repita o código/);
  expect(screen.queryByText(/privado/)).toBeNull();
  scan();
  await screen.findByText(/Caixa CX-01 · 1 de 3/);
  expect(screen.getByText(/Operador · operador-1/)).toBeTruthy();
  expect(beep).toHaveBeenCalledTimes(2);
  expect(rpc.mock.calls[0][1]).toEqual({org_id:'org',account_id:'ml',command:'scan',
    payload:{id:'s1',item:item.id,box:box.code,token:expect.any(String)}});
  expect(rpc.mock.calls[0]).toEqual(rpc.mock.calls[1]);
  expect(refresh).toHaveBeenCalledOnce();
});

it('envia recebimento parcial absoluto só da caixa alterada e protege o acumulado',async()=>{
  const received={...line,checked:3,received:1};
  const s={...shipment,status:'checking',boxes:[box,{...box,code:'CX-02'}],lines:[received,{...received,box:'CX-02'}]};
  for(const invalid of ['0','4','1.5',''])expect(()=>receipt(s.lines,{0:invalid})).toThrow();
  rpc.mockResolvedValue({data:{...s,lines:[received,{...received,box:'CX-02',received:2}]}});
  render(<Logistics {...props} shipments={[s]}/>);
  change('Recebido CX-02 MLB1:','2');
  click('Finalizar recebimento');
  expect(screen.getByRole('alert').textContent).toMatch(/faltam 3/);
  expect(rpc).not.toHaveBeenCalled();
  click('Salvar recebimento parcial');confirm();
  await waitFor(()=>expect(refresh).toHaveBeenCalledOnce());
  expect(rpc.mock.calls[0][1].payload).toEqual({id:'s1',status:'checking',lines:[{...received,box:'CX-02',received:2}]});
});

it('soma anúncios vinculados à mesma variação local em caixas diferentes',()=>{
  const shared=[{...item,mapped:'sku'},{...second,mapped:'sku',send:4}];
  const one={box,quantities:{[item.id]:6}};
  const two={box:{...box,code:'CX-02'},quantities:{}};
  expect(suggested(shared,[one,two],1)).toEqual({[second.id]:2});
  expect(()=>pack([one,{...two,quantities:{[second.id]:3}}],shared)).toThrow(/saldo local/);
});

it('impede divergência com entrega completa e permite finalizar com acumulado corrigido',async()=>{
  const s={...shipment,status:'checking',lines:[{...line,checked:3,received:2}]};
  rpc.mockResolvedValue({data:{...s,status:'finished',lines:[{...line,checked:3,received:3}],
    history:[...s.history,{at,status:'finished',actor:'operador-1'}]}});
  render(<Logistics {...props} shipments={[s]}/>);
  change('Recebido CX-01 MLB1:','3');
  click('Registrar divergência');
  expect(screen.getByRole('alert').textContent).toMatch(/Todas as unidades/);
  expect(rpc).not.toHaveBeenCalled();
  click('Finalizar recebimento');confirm();
  await waitFor(()=>expect(refresh).toHaveBeenCalledOnce());
  expect(rpc.mock.calls[0][1].payload).toEqual({id:'s1',status:'finished',lines:[{...line,checked:3,received:3}]});
  expect(screen.queryByText('Salvar recebimento parcial')).toBeNull();
});
