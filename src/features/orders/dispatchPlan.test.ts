import { expect,it,vi,afterEach } from 'vitest';
import { rankDispatch,dispatchBatches,type DispatchItem } from './dispatchPlan';
import { checkBlock,printPages } from './dispatchPrint';
import { type AgendaResult } from './dispatchAgenda';
const {invoke}=vi.hoisted(()=>({invoke:vi.fn()}));
vi.mock('../../lib/supabase',()=>({supabase:{functions:{invoke}}}));
afterEach(()=>invoke.mockReset());

function sale(id:string,product:string,quantity=1,shipment=id){
  return {order:{id,external_order_id:id,channel:'ML',status:'paid',shipment_id:shipment,marketplace_account_id:'loja'},
    item:{order_id:id,quantity,product_key:product,title:product}};
}
function plan(list:ReturnType<typeof sale>[],extra:DispatchItem[]=[],keys:string[]=[]){
  const agenda:Record<string,AgendaResult>={};
  for(const {order} of list)agenda[order.id]={orders:[order.id],shipmentId:order.shipment_id,
    shipmentStatus:'ready_to_ship',shipmentSubstatus:'ready_to_print',dispatchAt:null,labelAt:null};
  return rankDispatch(list.map(i=>i.order),agenda,[...list.map(i=>i.item),...extra],{keys,label:0,sheet:0,reverse:false});
}

it('ordena por pedidos, mantém variações distintas, une o carrinho e põe mistos no fim',()=>{
  const list=[sale('1','Azul',55),sale('2','Areia',1),sale('3','Areia',2),
    sale('4','Cinza',1,'9'),sale('5','Areia',2,'9'),sale('6','Vinho')];
  const {parcels,index}=plan(list,[sale('6','Vinho').item]);
  expect(parcels.map(p=>p.shipment)).toEqual(['2','3','1','6','9']);
  expect(parcels.map(p=>p.count)).toEqual([2,2,1,1,0]);
  expect(index.get('6')?.units).toBe(2);
  expect(index.get('4')).toBe(index.get('5'));
  expect(index.get('4')?.mixed).toBe(true);
  expect(plan([...list,sale('7','Azul'),sale('8','Azul')],[],parcels.map(p=>p.key))
    .parcels.slice(0,5).map(p=>p.shipment)).toEqual(['2','3','1','6','9']);
});

it('preserva todas as 286 etiquetas mesmo com a resposta fora de ordem',async()=>{
  const list=Array.from({length:286},(_,i)=>sale(String(i+1),String(i%7)));
  const {parcels}=plan(list);
  const zpl2=(id:string)=>btoa('^XA^FD'+id+'^FS^XZ');
  invoke.mockImplementation(async(_fn,{body})=>({data:{results:body.shipments.toReversed().map((shipment:string)=>
    ({shipment,zpl2:zpl2(shipment),orders:[{id:shipment}]}))}}));
  const {pages}=await printPages('org','label',parcels,()=>true,()=>{});
  expect(pages).toEqual(parcels.map(p=>zpl2(p.shipment)));
  expect(invoke).toHaveBeenCalledTimes(15);
  expect(invoke.mock.calls.every(([,request])=>request.body.format==='zpl2'&&!request.body.preview)).toBe(true);
  expect(dispatchBatches(parcels).every(batch=>batch.length<=20)).toBe(true);
});

it('interrompe se pedido, quantidade ou envio não conferir',()=>{
  const parcel=plan([sale('1','Manta',2)]).parcels[0];
  const lines=[{title:'Manta',sku:'A',quantity:1,variation:[]}];
  const results=[{shipment:'1',orders:[{id:'1',items:lines,pack:null}]}];
  expect(()=>checkBlock(parcel,results,'sheet')).toThrow(/Confira/);
  expect(()=>checkBlock(parcel,[],'label')).toThrow(/Confira/);
  expect(()=>checkBlock(parcel,[{...results[0],orders:[]}],'sheet')).toThrow(/Confira/);
});

it('a referência em PDF da prévia nunca entra na fila ZPL II',async()=>{
  const {parcels}=plan([sale('55','Manta')]);
  const zpl2=btoa('^XA^FO10,10^FD55^FS^XZ'),pdf=btoa('%PDF-1.4 visual');
  invoke.mockResolvedValue({data:{results:[{shipment:'55',orders:[{id:'55'}],zpl2,pdf}]}});
  const batch=await printPages('org','label',parcels,()=>true,()=>{},true);
  expect(batch).toEqual({pages:[zpl2],previewPdf:pdf});
  expect(invoke.mock.calls[0][1].body).toMatchObject({format:'zpl2',preview:true,shipments:['55']});
});

it('confere o envio do QR da etiqueta antes de aceitar o ZPL',()=>{
  const parcel=plan([sale('123','Manta')]).parcels[0];
  const label=(id:string)=>btoa('^XA^BQN,2,5^FDLA,{"id":"'+id+'","sender_id":1}^FS^XZ');
  const check=(id:string)=>checkBlock(parcel,[{shipment:'123',orders:[{id:'123',pack:null}],zpl2:label(id)}],'label');
  expect(check('123')).toBe(label('123'));
  expect(()=>check('456')).toThrow(/divergente/);
});
