import {act,cleanup,renderHook,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
// @ts-ignore jsdom needs Web Crypto from Node. The frontend config omits Node types.
import {webcrypto} from 'node:crypto';
import {useDispatchPrint} from './useDispatchPrint';
import type {AgendaResult,Order} from './dispatchAgenda';
import type {PickingBlock} from './pickingSheet';

const {native,api,rpc}=vi.hoisted(()=>({native:vi.fn(),api:vi.fn(),rpc:vi.fn()}));
vi.mock('@tauri-apps/api/core',()=>({isTauri:()=>true,invoke:native}));
vi.mock('../../lib/supabase',()=>({supabase:{rpc,functions:{invoke:api}}}));
// Stand in for canvas and the Windows spooler. Keep the actual planner, network client,
// ZPL parser, cross-printer preflight, persistence and job splitting active.
vi.mock('./pickingSheet',()=>({pickingOutput:(blocks:PickingBlock[],format:string)=>{
  const pages:string[]=[],positions:number[][]=[];
  for(let i=0;i<blocks.length;i+=8){
    const part=blocks.slice(i,i+8);
    pages.push(part.map(b=>b.number+'='+b.shipment).join(','));
    positions.push(part.map(b=>b.number));
  }
  return {pages:format==='pdf'?pages.map(p=>btoa('%PDF-'+p)):[],positions};
}}));
const zpl=(shipment:string)=>btoa('^XA^BQN,2,5^FDLA,{"id":"'+shipment+'","sender_id":1}^FS^XZ');
const orders=(count:number)=>Array.from({length:count},(_,i)=>({
  id:String(i+1),external_order_id:String(i+1),status:'paid',channel:'ML',marketplace_account_id:'a',
}));
function agenda(data:Order[]){
  const states:Record<string,AgendaResult>={};
  for(const {id} of data)states[id]={orders:[id],dispatchAt:null,labelAt:null,shipmentId:id,shipmentStatus:'ready_to_ship',shipmentSubstatus:'ready_to_print'};
  return states;
}
const product=(id:string)=>({order_id:id,product_key:'sku:A:variant',title:'Produto',quantity:1});
type Request={body:{orderIds:string[];shipments:string[];preview:boolean}};
function respond(_fn:string,{body}:Request){
  return {data:{results:[...new Set(body.shipments)].reverse().map(shipment=>({
    shipment,zpl2:zpl(shipment),pdf:body.preview?btoa('%PDF-'+shipment):undefined,
    orders:body.orderIds.filter((_,i)=>body.shipments[i]===shipment).reverse().map(id=>({
      id,pack:null,products:[product(id)],items:[{title:'Produto',sku:'A',quantity:1,variation:[]}],
    })),
  }))}};
}
const declaration=(shipment:string)=>btoa('^XA^FDDECLARACAO DE CONTEUDO^FS^FDREMETENTE^FS^FDDESTINATARIO^FS^FDDESCRICAO^FS^FDProduto '+shipment+'^FS^XZ');
function respondWithDeclarations(fn:string,args:Request){
  const answer=respond(fn,args);
  for(const row of answer.data.results)row.zpl2=btoa(atob(row.zpl2)+atob(declaration(row.shipment)));
  return answer;
}
function jobs(kind:string):string[][]{
  return native.mock.calls.filter(([cmd,args])=>cmd==='dispatch_print'&&args.kind===(kind==='sheet'?'sheet_pdf':kind)&&args.pages.length)
    .map(([,args])=>kind==='sheet'?args.pages.map((p:string)=>atob(p).slice(5)):args.pages);
}
function setup(data=orders(3),states=agenda(data),selected:string[]=[]){
  return renderHook(({rows,day})=>useDispatchPrint('org',day,rows,states,'','',selected,rows),
    {initialProps:{rows:data,day:'2026-12-28'}});
}
type View=ReturnType<typeof setup>;
async function ready(v:View){
  await waitFor(()=>expect(v.result.current.disabled).toBe(false));
}
async function print(v:View,kind:'label'|'sheet',single?:number){
  await ready(v);
  await act(()=>v.result.current.print(kind,single));
  expect(v.result.current.preview?.error).toBeUndefined();
  expect(v.result.current.preview?.verified).toBe(true);
  await act(async()=>{await Promise.all([v.result.current.confirmPrint(),v.result.current.confirmPrint()])});
}
function spool(cmd:string,args:{page:string}){
  return cmd==='dispatch_pdf_preview'?Promise.resolve(atob(args.page)):Promise.resolve();
}
beforeEach(()=>{
  vi.stubGlobal('crypto',webcrypto);
  native.mockImplementation(spool);
  api.mockImplementation(respond);
  rpc.mockImplementation(async(_name,{order_ids})=>({data:order_ids.map(product)}));
});
afterEach(()=>{vi.unstubAllGlobals();cleanup();localStorage.clear();vi.restoreAllMocks();native.mockReset();api.mockReset();rpc.mockReset()});

it.each([1,33,50,51,100,101,133,286,320])('confere %i envios antes do primeiro bloco e mantém a sequência completa',async n=>{
  const data=orders(n===33?35:n),states=agenda(data);
  if(n===33){states['34'].shipmentId='32';states['35'].shipmentId='33'}
  // In a large lot Mercado Envios may append a second fiscal format to each label.
  const danfe=(id:string)=>{
    const key=id.padStart(44,'0');
    return '^XA^FDChave de acesso^FS^FD'+key+'^FS^BCN,150,Y,N,N^FD>;'+key+'^FS^FDDANFE SIMPLIFICADO^FS^XZ';
  };
  if(n===320)api.mockImplementation((fn,args)=>{
    const answer=respond(fn,args);
    for(const row of answer.data.results)row.zpl2=btoa(atob(row.zpl2)+danfe(row.shipment));
    return answer;
  });
  const v=setup(data,states);
  await ready(v);
  await act(()=>v.result.current.print('label'));
  expect(v.result.current.preview).toMatchObject({count:n,verified:true});
  expect(v.result.current.preview?.image).toBeUndefined();
  expect(native.mock.calls.some(([cmd])=>cmd==='dispatch_pdf_preview')).toBe(false);
  expect(api.mock.calls.every(([,args])=>args.body.format==='zpl2'&&!('preview' in args.body))).toBe(true);
  expect(jobs('label')).toEqual([]);
  const physical=n===320?n*2:n;
  const sizes=Array.from({length:Math.ceil(physical/50)},(_,i)=>Math.min(50,physical-i*50));
  expect(native.mock.calls.filter(([cmd])=>cmd==='dispatch_validate').map(([,args])=>args.pages.length))
    .toEqual(sizes);
  expect(v.result.current.lot?.keys).toHaveLength(n);
  await act(()=>v.result.current.confirmPrint());
  const sequence=data.slice(0,n).map(r=>r.id);
  expect(jobs('label').map(batch=>batch.length)).toEqual(sizes);
  expect(jobs('label').flat()).toEqual(n===320?sequence.flatMap(id=>[zpl(id),btoa(danfe(id))]):sequence.map(zpl));
  expect(v.result.current.lot?.label).toBe(n);
  await print(v,'sheet');
  expect(jobs('sheet').flat().join(',')).toBe(sequence.map((id,i)=>(i+1)+'='+id).join(','));
  expect(v.result.current.lot?.sheet).toBe(Math.ceil(n/8));
});

it('abre outro bloco após 49 páginas para manter etiqueta e declaração juntas mesmo com a resposta invertida',async()=>{
  api.mockImplementation((fn,args)=>{
    const answer=respond(fn,args);
    const row=answer.data.results.find(r=>r.shipment==='50');
    if(row)row.zpl2=btoa(atob(row.zpl2)+atob(declaration('50')));
    return answer;
  });
  const data=orders(51),v=setup(data);
  await print(v,'label');
  expect(jobs('label')).toEqual([
    data.slice(0,49).map(row=>zpl(row.id)),
    [zpl('50'),declaration('50'),zpl('51')],
  ]);
  expect(v.result.current.lot?.label).toBe(51);
  await print(v,'sheet');
  expect(jobs('sheet').flat().join(',')).toBe(data.map((row,i)=>(i+1)+'='+row.id).join(','));
  expect(v.result.current.lot).toMatchObject({label:51,sheet:7});
});

it('retoma no primeiro envio não confirmado quando falha o segundo bloco de etiquetas com declaração',async()=>{
  api.mockImplementation(respondWithDeclarations);
  native.mockImplementation((cmd,args)=>{
    if(cmd==='dispatch_print'&&args.kind==='label'&&args.pages[0]===zpl('26'))return Promise.reject('Sem resposta');
    return spool(cmd,args);
  });
  const data=orders(51),v=setup(data);
  const pairs=data.map(({id})=>[zpl(id),declaration(id)]);
  const second=pairs.slice(25,50).flat();
  await print(v,'label');
  expect(v.result.current.lot).toMatchObject({label:25,uncertain:'label',pending:{from:25,end:50}});
  expect(jobs('label')).toEqual([pairs.slice(0,25).flat(),second]);
  native.mockImplementation(spool);
  vi.spyOn(window,'confirm').mockReturnValue(true);
  act(()=>v.result.current.resolveJob(false));
  await print(v,'label');
  expect(jobs('label').slice(2)).toEqual([second,pairs[50]]);
  expect(v.result.current.lot?.label).toBe(51);
});

it('reimprime só a etiqueta e a declaração da posição escolhida sem avançar o lote',async()=>{
  api.mockImplementation(respondWithDeclarations);
  const v=setup();
  await print(v,'label');
  const before=jobs('label').length;
  await print(v,'label',2);
  expect(jobs('label').slice(before)).toEqual([[zpl('2'),declaration('2')]]);
  expect(v.result.current.lot).toMatchObject({label:3,sheet:0});
});

it.each(['label','sheet'] as const)('mantém o final 7555 em 13º após resposta 16 antes de 13, reinício e novas vendas, começando por %s',async first=>{
  const data=orders(36),selected=data.slice(3).map(row=>row.id),states=agenda(data);
  // Selected order 16 occupies position 13. This shipment ID sorts at that position, too.
  for(const row of data)states[row.id].shipmentId=String(7539+Number(row.id));
  data[15].external_order_id='200002048967555';
  states['16'].orders=[data[15].external_order_id];
  api.mockImplementation((fn,args)=>{
    const response=respond(fn,args);
    const target=response.data.results.find(row=>row.shipment==='7555');
    if(target)target.orders[0].id=data[15].external_order_id;
    return response;
  });
  const initial=setup(data,states,selected);
  await print(initial,first);
  expect(initial.result.current.positions.get('a:shipment:7555')).toBe(13);
  const lot=initial.result.current.lot?.id;
  initial.unmount();
  const more=[...data,orders(37)[36]].reverse();
  const next=setup(more,{...agenda(more),...states});
  await print(next,first==='label'?'sheet':'label');
  expect(next.result.current.lot?.id).toBe(lot);
  const expected=selected.map(id=>states[id].shipmentId!);
  expect(jobs('label').flat()[12]).toEqual(zpl('7555'));
  expect(jobs('label').flat()).toEqual(expected.map(zpl));
  expect(jobs('sheet').flat().join(',').split(',')[12]).toBe('13=7555');
  expect(jobs('sheet').flat().join(',')).toBe(expected.map((id,i)=>(i+1)+'='+id).join(','));
  vi.spyOn(window,'confirm').mockReturnValue(true);
  act(()=>next.result.current.clear());
  expect(next.result.current.lot).toBeUndefined();
  expect(next.result.current.parcels).toHaveLength(37);
});

it('retoma só após conferência de bloco incerto, sem repetir o primeiro e sem reiniciar a posição',async()=>{
  const first=setup(orders(51));
  native.mockImplementation((cmd,args)=>{
    if(cmd==='dispatch_print'&&args.pages[0]===zpl('51'))return Promise.reject('Sem resposta');
    return spool(cmd,args);
  });
  await print(first,'label');
  expect(first.result.current.lot).toMatchObject({label:50,uncertain:'label'});
  first.unmount();
  native.mockImplementation(spool);
  const v=setup(orders(51));
  await waitFor(()=>expect(v.result.current.loaded).toBe(true));
  expect(v.result.current.disabled).toBe(true);
  vi.spyOn(window,'confirm').mockReturnValue(true);
  act(()=>v.result.current.resolveJob(false));
  await print(v,'label');
  expect(jobs('label').map(b=>b.length)).toEqual([50,1,1]);
  expect(v.result.current.lot?.label).toBe(51);
  await print(v,'sheet');
  await print(v,'label',13);
  await print(v,'sheet',13);
  expect(jobs('label').at(-1)).toEqual([zpl('13')]);
  expect(jobs('sheet').at(-1)).toEqual(['13=13']);
  expect(v.result.current.lot).toMatchObject({label:51,sheet:7});
});

it('reconsulta só o grupo que falhou e conserva a posição',async()=>{
  api.mockRejectedValueOnce(Error('offline'));
  const v=setup();
  await print(v,'label');
  expect(api.mock.calls[0][1]).toEqual(api.mock.calls[1][1]);
  expect(jobs('label')).toEqual([['1','2','3'].map(zpl)]);
});

it.each(['ZPL duplicado','variação','ausente','repetido','nativo'])('bloqueia antes de imprimir qualquer página com erro 51 · %s',async reason=>{
  api.mockImplementation((fn,args)=>{
    const result=respond(fn,args),rows=result.data.results;
    const row=rows.find(r=>r.shipment==='51');
    if(row){
      if(reason==='ZPL duplicado')row.zpl2=zpl('13');
      if(reason==='variação')row.orders[0].products[0].product_key='sku:A:outra';
      if(reason==='ausente')rows.splice(rows.indexOf(row),1);
      if(reason==='repetido')rows.push(row);
    }
    return result;
  });
  if(reason==='nativo')native.mockImplementation((cmd,args)=>
    cmd==='dispatch_validate'&&args.pages[0]===zpl('51')?Promise.reject('Arquivo 1 inválido'):spool(cmd,args));
  const v=setup(orders(51));
  await ready(v);
  await act(()=>v.result.current.print(reason==='ZPL duplicado'||reason==='nativo'?'label':'sheet'));
  expect(v.result.current.preview?.error).toContain('#051');
  await act(()=>v.result.current.confirmPrint());
  expect(jobs('label')).toEqual([]);
  expect(jobs('sheet')).toEqual([]);
  expect(v.result.current.lot?.label).toBe(0);
});

it('preserva o lote ao cancelar, descarta resposta atrasada e protege a troca de dia',async()=>{
  const v=setup();
  await ready(v);
  let resolve!:()=>void;
  api.mockImplementationOnce((fn,args)=>new Promise(r=>{resolve=()=>r(respond(fn,args))}));
  let task!:Promise<void>;
  act(()=>{task=v.result.current.print('sheet')});
  act(()=>v.result.current.cancelPreview());
  await act(async()=>{resolve();await task});
  expect(v.result.current.preview).toBeUndefined();
  expect(v.result.current.lot?.id).toBeTruthy();
  await act(()=>v.result.current.print('sheet'));
  v.rerender({rows:orders(3),day:'2026-12-29'});
  await act(()=>v.result.current.confirmPrint());
  expect(v.result.current.preview).toBeUndefined();
  expect(jobs('sheet')).toEqual([]);
});

it('bloqueia o segundo destino se os pedidos do pacote mudarem',async()=>{
  const v=setup();
  await print(v,'sheet');
  const changed=orders(3);
  changed[1].external_order_id='99';
  v.rerender({rows:changed,day:'2026-12-28'});
  await waitFor(()=>expect(v.result.current.hint).toContain('Um envio do lote mudou'));
  expect(v.result.current.disabled).toBe(true);
});

it('falha na prévia PDF bloqueia a Brother sem bloquear a Zebra',async()=>{
  native.mockImplementation((cmd,args)=>cmd==='dispatch_pdf_preview'?Promise.reject(Error('PDF inválido')):spool(cmd,args));
  const v=setup();
  await ready(v);
  await act(()=>v.result.current.print('sheet'));
  expect(v.result.current.preview?.error).toContain('PDF inválido');
  await act(()=>v.result.current.confirmPrint());
  expect(jobs('sheet')).toEqual([]);
  act(()=>v.result.current.cancelPreview());
  await print(v,'label');
  expect(jobs('label').flat()).toHaveLength(3);
});

it('baixa etiquetas sem imprimir nem avançar o lote',async()=>{
  const v=setup();
  await ready(v);
  const create=vi.fn(()=> 'blob:zpl');
  vi.stubGlobal('URL',class extends URL {static createObjectURL=create; static revokeObjectURL=vi.fn()});
  const links:string[]=[];
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this:HTMLAnchorElement){links.push(this.download)});
  await act(()=>v.result.current.downloadZpl());
  expect(links).toEqual(['Etiquetas-2026-12-28.zpl']);
  expect(create).toHaveBeenCalledWith(expect.any(Blob));
  expect(jobs('label')).toEqual([]);
  expect(v.result.current.lot).toMatchObject({label:0,sheet:0});
});

it.each(['label','sheet'] as const)('agrupa apenas o lote e deixa vendas únicas antes dos mistos, começando por %s',async first=>{
  const data=orders(17),states=agenda(data);
  const lines=['A','B','C','D','B','C','B','E','A','F','A','A','A','A','A','A','A'];
  const item=(id:string)=>({...product(id),product_key:'sku:'+lines[Number(id)-1]+':var',
    quantity:id==='4'?12:id==='3'?4:id==='9'?8:1});
  states['10'].shipmentId='9';
  rpc.mockImplementation(async(_name,{order_ids})=>({data:order_ids.map(item)}));
  api.mockImplementation((fn,args)=>{
    const result=respond(fn,args);
    for(const shipment of result.data.results)for(const row of shipment.orders){
      row.products=[item(row.id)];
      row.items[0].quantity=row.products[0].quantity;
      row.items[0].sku=row.products[0].product_key;
    }
    return result;
  });
  // A has many sales outside the selection and eight units in a mixed shipment.
  // Only one simple A is in this lot. D is a single sale of twelve units.
  const v=setup(data,states,data.slice(0,10).map(row=>row.id));
  await print(v,first);
  await print(v,first==='label'?'sheet':'label');
  const expected=['3','6','2','5','7','4','1','8','9'];
  expect(jobs('label').flat()).toEqual(expected.map(zpl));
  expect(jobs('sheet').flat().join(',')).toBe(expected.map((id,i)=>(i+1)+'='+id).join(','));
});

it('Brother entrega o mesmo PDF da prévia e mantém o lote mesmo se o ZPL da posição 001 divergir',async()=>{
  api.mockImplementation((fn,args)=>{
    const result=respond(fn,args);
    for(const row of result.data.results)row.zpl2=zpl('99999');
    return result;
  });
  const v=setup(orders(17));
  await print(v,'sheet');
  for(const [,args] of api.mock.calls){
    expect(args.body).toMatchObject({kind:'sheet',paired:true});
    expect(args.body).not.toHaveProperty('format');
    expect(args.body).not.toHaveProperty('preview');
  }
  const pdf=native.mock.calls.find(([cmd])=>cmd==='dispatch_pdf_preview')![1].page;
  const printed=native.mock.calls.filter(([cmd,args])=>cmd==='dispatch_print'&&args.pages.length);
  expect(printed).toHaveLength(1);
  expect(printed[0][1].kind).toBe('sheet_pdf');
  expect(printed[0][1].pages[0]).toBe(pdf);
  expect(atob(pdf)).toMatch(/^%PDF-1=1/);
  expect(printed[0][1].pages).toHaveLength(3);
  expect(native.mock.calls.some(([,args])=>args.kind==='label')).toBe(false);
  const lot=v.result.current.lot?.id;
  await act(()=>v.result.current.print('label'));
  expect(v.result.current.preview?.error).toContain('#001');
  expect(jobs('label')).toEqual([]);
  expect(v.result.current.lot).toMatchObject({id:lot,label:0,sheet:3});
});

it('permite omitir o DANFE sem perder as declarações em um lote misto',async()=>{
  const key='1'.repeat(44);
  const danfe='^XA^FDChave de acesso^FS^FD'+key+'^FS^BCN,150,Y,N,N^FD>;'+key+'^FS^FDDANFE SIMPLIFICADO^FS^XZ';
  api.mockImplementation((fn,args)=>{
    const answer=respond(fn,args);
    for(const row of answer.data.results){
      const extra=row.shipment==='1'?danfe:row.shipment==='2'?atob(declaration('2')):'';
      row.zpl2=btoa(atob(row.zpl2)+extra);
    }
    return answer;
  });
  const v=setup();
  await ready(v);
  await act(()=>v.result.current.print('label'));
  expect(v.result.current.preview).toMatchObject({total:3,danfes:1,declarations:1});
  await act(()=>v.result.current.confirmPrint(false));
  expect(jobs('label')).toEqual([[zpl('1'),zpl('2'),declaration('2'),zpl('3')]]);
});

it('mostra a posição do envio quando o validador nativo recusa a segunda folha',async()=>{
  api.mockImplementation(respondWithDeclarations);
  native.mockImplementation((cmd,args)=>cmd==='dispatch_validate'&&args.pages[0]===zpl('26')?
    Promise.reject('Arquivo 4 inválido'):spool(cmd,args));
  const v=setup(orders(27));
  await ready(v);
  await act(()=>v.result.current.print('label'));
  expect(v.result.current.preview?.error).toContain('#027');
  expect(jobs('label')).toEqual([]);
});
