import { expect,it,vi,afterEach } from 'vitest';
import { rankDispatch,dispatchBatches,type DispatchItem } from './dispatchPlan';
import { checkBlock,printPages } from './dispatchPrint';
import { type AgendaResult } from './dispatchAgenda';
import type { PickingBlock } from './pickingSheet';
const {invoke}=vi.hoisted(()=>({invoke:vi.fn()}));
vi.mock('../../lib/supabase',()=>({supabase:{functions:{invoke}}}));
afterEach(()=>invoke.mockReset());

function label(id:string){
  return btoa('^XA^BQN,2,5^FDLA,{"id":"'+id+'","sender_id":1}^FS^XZ');
}
function sale(id:string,product:string,quantity=1,shipment=id){
  return {order:{id,external_order_id:id,channel:'ML',status:'paid',shipment_id:shipment,marketplace_account_id:'loja'},
    item:{order_id:id,quantity,product_key:product,title:product}};
}
function plan(list:ReturnType<typeof sale>[],extra:DispatchItem[]=[],keys:string[]=[]){
  const agenda:Record<string,AgendaResult>={};
  for(const {order} of list)agenda[order.id]={orders:[order.external_order_id],shipmentId:order.shipment_id,
    shipmentStatus:'ready_to_ship',shipmentSubstatus:'ready_to_print',dispatchAt:null,labelAt:null};
  return rankDispatch(list.map(i=>i.order),agenda,[...list.map(i=>i.item),...extra],{keys,label:0,sheet:0,reverse:false});
}

it('ordena por unidades vendidas e inclui as unidades dos mistos sem deslocar os pacotes do fim',()=>{
  const list=[sale('1','Azul',55),sale('2','Areia',1),sale('3','Areia',2),
    sale('4','Cinza',1,'9'),sale('5','Areia',99,'9'),sale('6','Vinho')];
  const {parcels,index}=plan(list,[sale('6','Vinho').item]);
  expect(parcels.map(p=>p.shipment)).toEqual(['2','3','1','6','9']);
  expect(parcels.map(p=>p.count)).toEqual([102,102,55,2,0]);
  expect(index.get('6')?.units).toBe(2);
  expect(index.get('4')).toBe(index.get('5'));
  expect(index.get('4')).toMatchObject({mixed:true,units:100,product:'',ready:true});
  const frozen=plan([...list,sale('7','Vinho',100)],[],parcels.map(p=>p.key));
  expect(frozen.parcels.map(p=>p.shipment)).toEqual(['2','3','1','6','9','7']);
});

it('mantém 33 envios para 35 pedidos na mesma ordem no A4 e na Zebra',async()=>{
  const list=Array.from({length:33},(_,i)=>sale(String(i+1),'A'));
  list.push(sale('34','A',2,'13'),sale('35','B',8,'17'));
  for(const {order} of list)order.external_order_id='ML-'+order.id;
  const {parcels,index}=plan([...list].reverse());
  expect(index.size).toBe(35);
  expect(new Set(parcels.map(p=>p.shipment)).size).toBe(33);
  expect(parcels.map(p=>p.number)).toEqual(Array.from({length:33},(_,i)=>i+1));
  expect(parcels[12]).toMatchObject({shipment:'13',count:35,units:3,mixed:false});
  expect(parcels[12].rows.map(row=>row.external_order_id)).toEqual(['ML-13','ML-34']);
  expect(parcels[12].lines).toEqual([list[12].item,list[33].item]);
  expect(parcels.at(-1)).toMatchObject({shipment:'17',mixed:true,count:0,units:9});
  expect(index.get('35')).toBe(index.get('17'));
  expect(plan(list).parcels).toEqual(parcels);

  invoke.mockImplementation(async(_fn,{body})=>({data:{results:[...new Set<string>(body.shipments)].reverse().map(shipment=>({
    shipment,zpl2:label(shipment),
    orders:list.filter(({order})=>order.shipment_id===shipment).reverse().map(({order,item})=>({
      id:order.external_order_id,pack:null,products:[item],
      items:[{title:item.title,quantity:item.quantity,sku:item.product_key,variation:[]}],
    })),
  }))}}));
  const blocks:PickingBlock[]=[];
  const {pages}=await printPages('org','label',parcels,()=>true,()=>{},blocks);
  expect(pages).toEqual(parcels.map(p=>label(p.shipment)));
  expect(blocks.map(b=>[b.number,b.shipment,b.orders])).toEqual(
    parcels.map(p=>[p.number,p.shipment,p.rows.map(row=>row.external_order_id)]));
  expect(invoke.mock.calls.flatMap(([,request])=>request.body.orderIds)).toEqual(
    parcels.flatMap(p=>p.rows.map(row=>row.id)));
});

it('desempata por produto e envio em ordem numérica, inclusive quando a colação considera as chaves iguais',()=>{
  const list=[sale('10','A2'),sale('2','A02'),sale('3','A02'),sale('01','A2'),sale('1','A10',2)];
  const expected=['2','3','01','10','1'];
  expect(plan(list).parcels.map(p=>p.shipment)).toEqual(expected);
  expect(plan(list.reverse()).parcels.map(p=>p.shipment)).toEqual(expected);
});

it('soma por SKU e variação e conserva a chave original para conferir cada linha',()=>{
  const a='sku:EXT:ml:loja:MLB1:12',b='sku:EXT:ml:loja:MLB1:13';
  const list=[sale('1',a,2),sale('2','sku:EXT:ml:loja:MLB2:12',3),sale('3',b,4),
    sale('4',a),sale('5','ml:loja:MLB3:'),sale('6','ml:loja:MLB4:')];
  const {parcels,index}=plan(list,[sale('4',b).item]);
  expect(parcels.map(p=>p.count)).toEqual([6,6,5,1,1,0]);
  expect(index.get('1')?.lines).toEqual([list[0].item]);
  expect(index.get('4')?.mixed).toBe(true);
  expect(plan([sale('4',b)],[sale('4',a).item]).index.get('4')?.lines).toEqual(index.get('4')?.lines);
  expect(index.get('5')?.product).not.toBe(index.get('6')?.product);
});

it('mantém a variação interna e agrupa anúncios sem variação pelo SKU externo',()=>{
  const sku='sku:AZ:01';
  const list=[sale('1',sku+':v1',2),sale('2',sku+':v1',3),sale('3',sku+':v2'),
    sale('4',sku+':ml:loja:MLB1:',2),sale('5',sku+':ml:loja:MLB2:',2)];
  const {parcels,index}=plan(list);
  expect(parcels.map(p=>p.count)).toEqual([5,5,4,4,1]);
  expect(index.get('1')?.product).toBe(sku+':v1');
  expect(index.get('4')?.product).toBe(sku+':ml:');
  expect(index.get('4')?.title).toMatch(/ · AZ:01$/);
});

it('bloqueia o envio inteiro se faltar um pedido ou se uma linha for inválida',()=>{
  const first=sale('1','A'),second=sale('2','A',1,'1');
  const state={orders:['1','2'],shipmentId:'1',shipmentStatus:'ready_to_ship',
    shipmentSubstatus:'ready_to_print',dispatchAt:null,labelAt:null};
  const agenda={'1':state,'2':state};
  const rows=[first.order,second.order];
  for(const {parcels} of [
    rankDispatch(rows,agenda,[first.item]),
    rankDispatch([first.order],agenda,[first.item]),
    plan([first,second],[sale('1','B',0).item]),
    plan([first,second],[sale('2','  ').item]),
  ]){
    expect(parcels[0]).toMatchObject({ready:false,product:'',count:0,units:0,title:'Produto a conferir'});
    expect(()=>dispatchBatches(parcels)).toThrow(/envio/i);
  }
});

it('não libera parte de um carrinho com envios divergentes ou sem identificação',()=>{
  const list=[sale('1','A'),sale('2','A')];
  const rows=list.map(({order})=>({...order,pack_id:'99'}));
  const state={orders:['1'],shipmentId:'1',shipmentStatus:'ready_to_ship',
    shipmentSubstatus:'ready_to_print',dispatchAt:null,labelAt:null};
  for(const shipmentId of ['2','']){
    const agenda={'1':state,'2':{...state,orders:['2'],shipmentId}};
    const {parcels}=rankDispatch(rows,agenda,list.map(({item})=>item));
    expect(parcels.filter(p=>p.ready||p.count)).toEqual([]);
  }
});

it('conta uma vez o pedido repetido e impede repetir um envio na impressão',()=>{
  const {order,item}=sale('1','A',3);
  const state={orders:['1'],shipmentId:'1',shipmentStatus:'ready_to_ship',
    shipmentSubstatus:'ready_to_print',dispatchAt:null,labelAt:null};
  const {parcels}=rankDispatch([order,{...order}],{'1':state},[item]);
  expect(parcels).toHaveLength(1);
  expect(parcels[0]).toMatchObject({count:3,units:3,rows:[order],lines:[item]});
  expect(()=>dispatchBatches([...parcels,...parcels])).toThrow(/repetido/i);
});

it('respeita 50 pedidos por chamada sem quebrar envios ou alterar posições',()=>{
  const list=Array.from({length:52},(_,i)=>sale(String(i+1),'A',1,i<49?'1':i<51?'2':'3'));
  const {parcels}=plan(list);
  expect(dispatchBatches(parcels)).toEqual([[parcels[0]],[parcels[1],parcels[2]]]);
  const exact=plan(list.slice(0,50)).parcels;
  expect(dispatchBatches(exact)).toEqual([exact]);
  expect(()=>dispatchBatches(plan(list.map(({order})=>sale(order.id,'A',1,'1'))).parcels)).toThrow(/50 pedidos/);
});

it('preserva todas as 286 etiquetas mesmo com a resposta fora de ordem',async()=>{
  const list=Array.from({length:286},(_,i)=>sale(String(i+1),String(i%7)));
  const {parcels}=plan(list);
  invoke.mockImplementation(async(_fn,{body})=>({data:{results:body.shipments.toReversed().map((shipment:string)=>
    ({shipment,zpl2:label(shipment),orders:[{id:shipment}]}))}}));
  const {pages}=await printPages('org','label',parcels,()=>true,()=>{});
  expect(pages).toEqual(parcels.map(p=>label(p.shipment)));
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

it('a Zebra só solicita ZPL II e ignora PDF extra na resposta',async()=>{
  const {parcels}=plan([sale('55','Manta')]);
  const zpl2=label('55'),pdf=btoa('%PDF-1.4 visual');
  invoke.mockResolvedValue({data:{results:[{shipment:'55',orders:[{id:'55'}],zpl2,pdf}]}});
  const batch=await printPages('org','label',parcels,()=>true,()=>{});
  expect(batch).toEqual({pages:[zpl2],documents:[undefined]});
  expect(invoke.mock.calls[0][1].body).not.toHaveProperty('preview');
  expect(invoke.mock.calls[0][1].body).toMatchObject({format:'zpl2',shipments:['55']});
});

it('confere o envio do QR da etiqueta antes de aceitar o ZPL',()=>{
  const parcel=plan([sale('123','Manta')]).parcels[0];
  const check=(id:string)=>checkBlock(parcel,[{shipment:'123',orders:[{id:'123',pack:null}],zpl2:label(id)}],'label');
  expect(check('123')).toEqual({label:label('123')});
  expect(()=>check('456')).toThrow(/divergente/);
});
