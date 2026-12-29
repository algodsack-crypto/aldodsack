import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import FullPrint from './FullPrint';
import { printer } from '../orders/dispatchPrint';
import { enqueue, printPlan, type Progress } from './printManifest';
import { sheetJob } from './fullPrintSheets';
import { labelJob } from './fullPrintZpl';
import { qr, code128 } from './fullPrintCodes';
import type { Item, Shipment } from './types';

vi.mock('../orders/dispatchPrint', () => ({printer:vi.fn()}));
const items = ['A','B'].map((v,i) => ({
  id:'MLB1:'+v,mlb:'MLB1',variant:v,inventory:'INV'+v,barcode:'00'+i,sku:'SKU'+v,
  title:'Produto '+v,variation:v,restricted:false,
})) as Item[];
const shipment:Shipment = {
  id:'envio',reference:'ref',center:'SP',status:'preparing',appointment:'',created:'',history:[],
  boxes:['C2','C1'].map(code => ({code,length:30,height:10,width:20,weight:2.5})),
  lines:[
    {id:'MLB1:B',box:'C2',qty:2,checked:1,received:0},
    {id:'MLB1:A',box:'C1',qty:1,checked:0,received:0},
    {id:'MLB1:B',box:'C1',qty:1,checked:0,received:0},
  ],
};
const plan = printPlan(shipment,items);
const bar = (value:string) => '^XA^CI28^FO10,20^A0N,24,24^FDOrigem^FS^BY2^FO10,60^BCN,90,Y,N,N^FD'+value+'^FS^XZ';
const volume = (value:string) => '^XA^FO30,30^BQN,2,5^FDLA,'+value+'^FS^XZ';
const file = (raw:string) => {
  const bytes = new TextEncoder().encode(raw);
  return {name:'ml.zpl',size:bytes.length,arrayBuffer:async () => bytes.buffer} as File;
};
const text = vi.fn(), rect = vi.fn();
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({
    measureText:(s:string) => ({width:s.length*14}),fillText:text,fillRect:rect,strokeRect:vi.fn(),
    save:vi.fn(),restore:vi.fn(),translate:vi.fn(),scale:vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockReturnValue('data:image/png;base64,UE5H');
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('consolida produtos na ordem da remessa, separa caixas e mantém totais no A4', () => {
  expect(plan.products.map(r => [r.product.sku,r.qty])).toEqual([['SKUB',3],['SKUA',1]]);
  const picking = sheetJob(plan,'picking');
  expect(picking.image(0)).toBe(picking.page(0));
  const lines = text.mock.calls.map(c => c[0]);
  expect(lines.indexOf('Produto B · B')).toBeLessThan(lines.indexOf('Produto A · A'));
  const check = sheetJob(plan,'check');
  expect(check.total).toBe(2);
  expect(check.name(0)).toBe('Caixa C2');
  check.page(0);
  expect(text.mock.calls.some(([v]) => v.includes('Conferido 1 / 2'))).toBe(true);
  sheetJob(plan,'summary').page(0);
  expect(text.mock.calls.some(([v]) => v.includes('4 unidade(s)'))).toBe(true);
});

it('bloqueia remessa inconsistente, cancelada, quantidades ou vínculos inválidos', () => {
  for (const patch of [{status:'cancelled'},{boxes:[]},{boxes:[...shipment.boxes,shipment.boxes[0]]},
    {lines:[...shipment.lines,shipment.lines[0]]},{lines:[{...shipment.lines[0],qty:0}]}])
    expect(() => printPlan({...shipment,...patch},items)).toThrow();
  expect(() => printPlan(shipment,items.slice(1))).toThrow();
});

it('preserva bytes RAW, expande uma etiqueta por produto e não multiplica um lote completo', async () => {
  const b = bar('INVB').replace('Origem','Ação');
  for (const copies of [1,3]) {
    const job = await labelJob(plan,'product',[file(bar('000')),file(b.repeat(copies))]);
    expect(job.total).toBe(4);
    expect([0,1,2,3].map(i => job.page(i))).toEqual([b,b,b,bar('000')].map(v => btoa(String.fromCharCode(...new TextEncoder().encode(v)))));
    expect(job.image(0)).toBe('UE5H');
    expect(text.mock.calls[0][0]).toBe('Ação');
    expect(rect.mock.calls.length).toBeGreaterThan(10);
  }
});

it('associa QR pelo conteúdo exato e ordena pelos volumes da folha', async () => {
  const job = await labelJob(plan,'volume',[file(volume('C1')+volume('C2'))]);
  expect(atob(job.page(0))).toBe(volume('C2'));
  job.image(0);
  expect(rect.mock.calls.length).toBeGreaterThan(100);
  expect(qr('C2','L')[0].slice(0,8)).toEqual([1,1,1,1,1,1,1,0]);
  expect(code128('A').widths).toBe('2112141113231311232331112');
});

it('rejeita cópias ambíguas, lotes incompletos, códigos falsos, comandos e quantidades perigosos', async () => {
  for (const input of [bar('INVB').repeat(2),bar('INVB').repeat(4),bar('SKU'),bar('INVBX'),bar('001')+bar('INVB'),
    bar('INVB').replace('^XA','^XA^PQ2'),bar('INVB').replace('^XA','^XA~JA'),bar('INVB').replace('^XA','^XA^JUS'),
    bar('INVB').replace('^XA','^XA^SN001,1,Y'),bar('INVB').replace('^XA','^XA^FX! U1'),
    '^XA^FDINVB^FS^XZ','^XA^XZ',bar('INVB')+'garbage',''])
    await expect(labelJob(plan,'product',[file(bar('INVA')+input)])).rejects.toThrow();
  await expect(labelJob(plan,'volume',[file(volume('C1')+volume('C2').repeat(2))])).rejects.toThrow();
  const ambiguous = printPlan(shipment,items.map(p => ({...p,barcode:'001'})));
  await expect(labelJob(ambiguous,'product',[file(bar('INVA')+bar('001'))])).rejects.toThrow();
});

it('divide as etiquetas da Zebra em trabalhos de até 50 páginas, preservando códigos e posições', async () => {
  const job = {...sheetJob(plan,'summary'), kind:'product' as const,total:103,page:(i:number)=>String(i)};
  const batches:string[][]=[];
  const steps:Progress[]=[];
  await enqueue(job,0,103,async(_kind,pages)=>{batches.push(pages)},()=>true,p=>steps.push(p));
  expect(batches.map(p=>p.length)).toEqual([0,50,50,3]);
  expect(batches.flat()).toEqual(Array.from({length:103},(_,i)=>String(i)));
  expect(steps).toEqual([{sent:0,pending:50},{sent:50},{sent:50,pending:100},{sent:100},{sent:100,pending:103},{sent:103}]);
});

it('registra lote incerto e permite retomar só o intervalo escolhido', async () => {
  const job = {...sheetJob(plan,'summary'),total:14,page: (i:number) => String(i)};
  const steps:Progress[] = [];
  const send = vi.fn(async (_kind:string,pages:string[]) => { if (pages[0]==='10') throw Error('fila'); });
  await expect(enqueue(job,0,14,send,() => true,p => steps.push(p))).rejects.toThrow('fila');
  expect(steps).toEqual([{sent:0,pending:10},{sent:10},{sent:10,pending:14}]);
  await enqueue(job,11,14,send,() => true,p => steps.push(p));
  expect(send).toHaveBeenLastCalledWith('sheet',['11','12','13']);
});

it('exige imagem carregada, confirma RAW e avisa na reimpressão, descarta prévia obsoleta', async () => {
  const view = render(<FullPrint shipment={shipment} items={items}/>);
  const choose = () => fireEvent.change(screen.getByLabelText('Etiquetas de volume'),{target:{files:[file(volume('C1')+volume('C2'))]}});
  choose();
  const confirm = await screen.findByText('Confirmar impressão (2)');
  fireEvent.click(confirm);
  expect(printer).not.toHaveBeenCalled();
  fireEvent.load(screen.getByRole('img'));
  fireEvent.click(confirm);
  await waitFor(() => expect(printer).toHaveBeenLastCalledWith('label',[btoa(volume('C2')),btoa(volume('C1'))]));
  choose();
  await screen.findByText(/Possível reimpressão/);
  view.rerender(<FullPrint shipment={{...shipment,reference:'outra'}} items={items}/>);
  expect(screen.queryByRole('dialog')).toBeNull();
});
