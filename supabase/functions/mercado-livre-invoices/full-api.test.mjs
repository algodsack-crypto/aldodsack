import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectFull } from './full-api.ts';

const input={seller:'42',listings:[],inventories:[],offset:0,since:'2026-06-01',today:'2026-06-30',scroll:null};
const plans='/marketplace/fbm/sellers/42/user-products/replenishment';
const operations='/stock/fulfillment/operations/search';
const page=(results=[],total=results.length,offset=0)=>({seller_id:42,results,paging:{offset,limit:20,total}});
const movements=(results=[],scroll=null)=>({results,paging:{scroll,total:results.length}});
const entry=(id,fields={})=>({id,status_code:200,body:{id,site_id:'MLB',seller_id:42,title:'Café',...fields}});
const stock=inventory_id=>({inventory_id,total:10,available_quantity:8,not_available_quantity:2,
  not_available_detail:[{status:'noFiscalCoverage',quantity:2}]});
const plan=inventory_id=>({identifiers:{inventory_id},product:{tags:[]},stock:{shipping_urgency:'THIS_WEEK'},
  recommendation:{recommendation_type:'REPLENISH',suggested_quantity:{type:'exact',value:5}},
  sales:{sales_history:[{start_date:'2026-06-01',end_date:'2026-06-07',units_sold:8,days_out_of_stock:2}]}});
const inbound={id:123,seller_id:'42',date_created:'2026-06-12T13:00:00Z',type:'INBOUND_RECEPTION',
  inventory_id:'ABC123',detail:{available_quantity:3},result:{available_quantity:11},
  external_references:[{type:'inbound_id',value:'0001'}]};

async function run(options={},reply=()=>undefined){
  const calls=[];
  const result=await collectFull({...input,...options,get:async(...args)=>{
    calls.push(args);
    const url=new URL(args[0],'https://example.invalid');
    const body=await reply(url.pathname,url.searchParams);
    if(body instanceof Response)return body;
    return Response.json(body??(url.pathname===plans?page():url.pathname===operations?movements():null));
  }});
  for(const args of calls){
    assert.equal(args.length,1);
    assert.match(args[0],/^\/[^/]/);
  }
  return {...result,paths:calls.flat()};
}

test('multiget em lotes de 20, variações por inventário, SKU, foto HTTPS e item fora do Full',async()=>{
  const listings=Array.from({length:21},(_,i)=>'MLB'+(i+1));
  const result=await run({listings:[...listings,'MLB1']},(path,params)=>{
    if(path!=='/items/bulk')return;
    return params.get('ids').split(',').map(id=>id==='MLB1'?entry(id,{
      inventory_id:'PAI',seller_custom_field:'geral',pictures:[
        {id:'a',url:'http://http2.mlstatic.com/a.jpg'},{id:'b',secure_url:'https://http2.mlstatic.com/b.jpg'}],
      variations:[{id:99,inventory_id:'ABC123',user_product_id:'MLBU123',picture_ids:['b'],
        attributes:[{id:'SELLER_SKU',value_name:' sku '}],attribute_combinations:[{name:'Cor',value_name:'Azul'}]},
        {id:'100',inventory_id:null}],
    }):entry(id,{thumbnail:'https://http2.mlstatic.com.evil.invalid/foto',inventory_id:null}));
  });
  assert.deepEqual(result.paths.slice(0,2),['/items/bulk?ids='+listings.slice(0,20).join(','),'/items/bulk?ids=MLB21']);
  assert.equal(result.items.length,22);
  assert.deepEqual(result.items.slice(0,3),[
    {mlb:'MLB1',variant:'99',inventory:'ABC123',photo:'https://http2.mlstatic.com/b.jpg',product:'MLBU123',
      title:'Café',sku:'sku',variation:'Cor: Azul'},
    {mlb:'MLB1',variant:'100',inventory:null,photo:'https://http2.mlstatic.com/a.jpg',product:null,
      title:'Café',sku:'geral',variation:''},
    {mlb:'MLB2',variant:'',inventory:null,photo:null,product:null,title:'Café',sku:'',variation:''},
  ]);
  assert.deepEqual(result.errors,[]);
});

test('descarta vendedor, site e IDs alheios, sem perder itens válidos ou revelar corpo de erro',async()=>{
  const r=await run({listings:['MLB1','MLB2','MLB3','MLB4','MLB5','MLA6']},path=>{
    if(path==='/items/bulk')return [
      entry('MLB1',{seller_id:43,title:'privado'}),entry('MLB2',{site_id:'MLA'}),entry('MLB3'),
      {id:'MLB4',status_code:403,body:{message:'privado'}},entry('MLB5',{id:'MLB6'}),entry('MLB7')];
  });
  assert.deepEqual(r.items.map(i=>i.mlb),['MLB3']);
  assert.deepEqual(r.errors,['items:invalid','items:403']);
  assert.doesNotMatch(JSON.stringify(r),/privado|MLA6/);
});

test('estoque por inventário em lotes limitados, sem fabricar saldo em respostas inválidas',async()=>{
  let active=0,peak=0;
  const inventories=Array.from({length:16},(_,i)=>'I'+i);
  const r=await run({inventories:[...inventories,'I0','../privado']},async path=>{
    const inv=path.match(/^\/inventories\/(I\d+)\/stock\/fulfillment$/)?.[1];
    if(!inv)return;
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
    if(inv==='I1')return new Response('privado',{status:403});
    if(inv==='I2')return stock('I3');
    if(inv==='I3')return {...stock(inv),total:11};
    if(inv==='I4')return {...stock(inv),available_quantity:null};
    if(inv==='I5')throw Error('privado');
    if(inv==='I6')return new Response('privado');
    return stock(inv);
  });
  assert.equal(peak,4);
  assert.equal(r.paths.length,18);
  assert.equal(r.stocks.length,10);
  assert.deepEqual(r.stocks[0],{inventory:'I0',total:10,available:8,unavailable:2,details:{noFiscalCoverage:2}});
  assert.deepEqual(r.errors.sort(),['stock:403','stock:invalid','stock:network']);
  assert.doesNotMatch(JSON.stringify(r),/privado/);
});

test('uma página por seller, recomendações parciais, restrições e histórico semanal',async()=>{
  const rows=Array.from({length:20},(_,i)=>plan('I'+i));
  rows[1].recommendation={recommendation_type:'NO_REPLENISHMENT_BY_RESTRICTION',suggested_quantity:null};
  rows[2].product.tags.push('is_restricted');
  rows[2].recommendation.suggested_quantity={type:'range',min:2,max:8};
  rows[3]={identifiers:{inventory_id:null}};
  rows[4].sales.sales_history=null;
  rows[5].sales.sales_history[0].units_sold=null;
  const r=await run({offset:20},path=>path===plans?Response.json({...page(rows,41,20),
    warnings:[{code:'partial_content',content_missing:['sales']}]},{status:206}):undefined);
  assert.equal(r.paths[0],plans+'?country=BR&limit=20&offset=20');
  assert.equal(r.paths.length,2);
  assert.equal(r.offset,40);
  assert.equal(r.plans.length,18);
  assert.deepEqual(r.plans[0],{inventory:'I0',suggested:5,restricted:false,urgency:'THIS_WEEK',
    history:[{start:'2026-06-01',end:'2026-06-07',sold:8,out:2}]});
  assert.equal(r.plans[1].suggested,null);
  assert.equal(r.plans[1].restricted,true);
  assert.equal(r.plans[2].restricted,true);
  assert.equal(r.plans[2].suggested,null);
  assert.deepEqual(r.plans[3].history,[]);
  assert.deepEqual(r.errors,['plans:206','plans:invalid']);
  const last=await run({offset:40},path=>path===plans?page([plan('I40')],41,40):undefined);
  assert.equal(last.offset,0);
  assert.deepEqual(last.errors,[]);
});

test('operações por vendedor, saldo e delta distintos, referência inbound e scroll opaco',async()=>{
  const scroll='a+b/c==:123';
  const r=await run({scroll},path=>path===operations?movements([inbound,
    {...inbound,id:'124',type:'sale_confirmation',detail:{available_quantity:-2},result:null,
      external_references:[{type:'shipment_id',value:'444'}]},
    {...inbound,id:125,seller_id:999},{...inbound,id:126,detail:{}},
  ],'next'):undefined);
  assert.equal(r.paths.length,2);
  const url=new URL(r.paths[1],'https://example.invalid');
  assert.equal(url.pathname,operations);
  assert.deepEqual(Object.fromEntries(url.searchParams),{
    seller_id:'42',date_from:input.since,date_to:input.today,limit:'100',scroll});
  assert.deepEqual(r.operations,[
    {id:'123',inventory:'ABC123',at:inbound.date_created,type:'INBOUND_RECEPTION',delta:3,available:11,reference:'0001'},
    {id:'124',inventory:'ABC123',at:inbound.date_created,type:'SALE_CONFIRMATION',delta:-2,available:null,reference:'444'},
  ]);
  assert.equal(r.scroll,'next');
  assert.deepEqual(r.errors,['operations:invalid']);
  const last=await run({},path=>path===operations?movements([inbound],''):undefined);
  assert.equal(last.scroll,null);
  assert.deepEqual(last.errors,[]);
});

test('429 bloqueia novas chamadas, inclusive se vier dentro do multiget',async()=>{
  const limited=await run({listings:['MLB1','MLB2'],inventories:['I1']},()=>[
    entry('MLB1'),{id:'MLB2',status_code:429,body:{}}]);
  assert.equal(limited.paths.length,1);
  assert.equal(limited.items.length,1);
  assert.deepEqual(limited.errors,['items:429']);
  const stocks=await run({inventories:['I1','I2','I3','I4','I5'],offset:20},path=>
    path.includes('/I1/')?new Response(null,{status:429}):stock(path.split('/')[2]));
  assert.equal(stocks.paths.length,4);
  assert.equal(stocks.stocks.length,3);
  assert.equal(stocks.offset,20);
  assert.deepEqual(stocks.errors,['stock:429']);
});

test('página rejeitada mantém offset, janelas inválidas e seller inválido não vão à API',async()=>{
  for(const bad of [{...page([plan('I1')],21,20),seller_id:43},page([],0,0)]){
    const r=await run({offset:20},path=>path===plans?bad:undefined);
    assert.equal(r.offset,20);
    assert.deepEqual(r.plans,[]);
    assert.deepEqual(r.errors,['plans:invalid']);
  }
  for(const since of ['2026-04-01','2026-06-31','2026-6-1',input.today]){
    const r=await run({since});
    assert.equal(r.paths.length,1);
    assert.deepEqual(r.errors,['operations:invalid']);
  }
  assert.deepEqual((await run({seller:'../42'})).paths,[]);
});

test('página curta usa o número recebido, aceita zero explícito e rejeita operação sem cursor',async()=>{
  const r=await run({inventories:['I1']},path=>{
    if(path===plans)return {...page([plan('I1')],8),paging:{offset:0,limit:2,total:8}};
    if(path===operations)return {results:[inbound],paging:{total:1}};
    return {inventory_id:'I1',total:0,available_quantity:0,not_available_quantity:0,not_available_detail:[]};
  });
  assert.equal(r.offset,1);
  assert.deepEqual(r.stocks,[{inventory:'I1',total:0,available:0,unavailable:0,details:{}}]);
  assert.deepEqual(r.operations,[]);
  assert.deepEqual(r.errors,['operations:invalid']);
});

test('falhas HTTP das páginas não expõem corpo nem anulam as demais consultas',async()=>{
  const r=await run({listings:['MLB1'],offset:20},path=>{
    if(path==='/items/bulk')return [entry('MLB1')];
    return new Response('privado',{status:path===plans?503:400});
  });
  assert.equal(r.items.length,1);
  assert.equal(r.offset,20);
  assert.equal(r.scroll,null);
  assert.deepEqual(r.errors,['plans:503','operations:400']);
  assert.doesNotMatch(JSON.stringify(r),/privado/);
});

test('rotina do servidor consulta movimentos dos inventários confirmados, inclusive no scroll',async()=>{
  let pages=0;
  const r=await run({discover:true,inventories:['ABC123','XYZ456']},(path,params)=>{
    if(path.startsWith('/inventories/'))return stock(path.split('/')[2]);
    if(path===operations){
      assert.equal(params.get('inventory_id'),'ABC123,XYZ456');
      return pages++?movements([{...inbound,id:456,inventory_id:'XYZ456'}]):movements([inbound],'next');
    }
  });
  assert.deepEqual(r.errors,[]);
  assert.deepEqual(r.operations.map(m=>m.id),['123','456']);
  const empty=await run({discover:true});
  assert.ok(!empty.paths.some(path=>path.startsWith(operations)));
});

test('limite do relatório não perde saldos e pausa só as operações',async()=>{
  const opts={discover:true,inventories:['ABC123','XYZ456']};
  for(const operationCount of [1,0]){
    let requests=0;
    const r=await run({...opts,operationCount},(path,params)=>{
      if(path.startsWith('/inventories/'))return stock(path.split('/')[2]);
      if(path===operations){
        requests++;
        assert.equal(params.get('inventory_id'),'ABC123');
        assert.equal(params.get('limit'),'100');
        return new Response(null,{status:429});
      }
    });
    assert.deepEqual(r.errors,operationCount?['operations:429']:[]);
    assert.equal(requests,operationCount);
    assert.equal(r.stocks.length,2);
  }
});
