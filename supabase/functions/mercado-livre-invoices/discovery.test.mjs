import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discoveryStart, discoverSales } from './discovery.ts';

const from=Date.parse('2026-01-01T00:00:00.123Z'),to=from+2*86400000;
const iso=ms=>new Date(ms).toISOString();
const order=id=>({id,seller:{id:42},status:'paid',shipping:{id:77},date_created:iso(from)});
const page=(results,total=results.length,offset=0)=>Response.json({results,paging:{offset,limit:50,total}});
const search=path=>new URL(path,'https://example.invalid').searchParams;

test('início da descoberta muda à meia-noite de São Paulo, inclusive na virada do ano e em ano bissexto',()=>{
  for(const [through,start] of [
    ['2026-01-01T02:59:59.999Z','2025-12-30T03:00:00.000Z'],
    ['2026-01-01T03:00:00.000Z','2025-12-31T03:00:00.000Z'],
    ['2024-03-01T15:42:17.123Z','2024-02-29T03:00:00.000Z'],
  ])assert.equal(iso(discoveryStart(Date.parse(through))),start);
});

test('consulta somente pedidos por criação e salva apenas dados fiscais, mesmo sem catálogo',async()=>{
  const batches=[];
  const count=await discoverSales(async (...args)=>{
    assert.equal(args.length,1);
    assert.ok(args[0].startsWith('/orders/search?'));
    assert.deepEqual(Object.fromEntries(search(args[0])),{seller:'42',sort:'date_desc',limit:'50',offset:'0',
      'order.date_created.from':iso(from),'order.date_created.to':iso(to)});
    return page([
      {...order(1),pack_id:'99',last_updated:'2026-01-02T10:00:00-03:00',currency_id:'USD',total_amount:19.99,
        buyer:{name:'privado'},shipping:{id:'77',receiver_address:'privado'},order_items:[null]},
      {...order('2'),seller:{id:'42'},status:'cancelled',last_updated:'inválida',total_amount:null},
      {...order(3),status:'pending'}, {...order(4),shipping:null}, {...order(5),status:'cancelled',shipping:{id:null}},
    ]);
  },'42',from,to,async rows=>batches.push(rows));
  assert.equal(count,2);
  assert.deepEqual(batches,[[
    {id:'1',status:'paid',pack:'99',shipmentId:'77',updatedAt:'2026-01-02T13:00:00.000Z',currency:'USD',totalMinor:1999},
    {id:'2',status:'cancelled',pack:null,shipmentId:'77',updatedAt:iso(from),currency:'BRL',totalMinor:null},
  ]]);
});

test('pagina pelo total bruto até 1000 e aguarda cada lote',async()=>{
  const offsets=[],sizes=[];
  const count=await discoverSales(async path=>{
    const offset=Number(search(path).get('offset'));
    assert.equal(offset,sizes.length*50);
    offsets.push(offset);
    return page(Array.from({length:50},(_,i)=>({...order(offset+i+1),status:i?'paid':'pending'})),1000,offset);
  },'42',from,to,async rows=>{
    await Promise.resolve();
    sizes.push(rows.length);
  });
  assert.equal(count,980);
  assert.deepEqual(offsets,Array.from({length:20},(_,i)=>i*50));
  assert.deepEqual(sizes,Array(20).fill(49));
});

test('divide mais de 1000 pedidos em intervalos inclusivos sem perder ou repetir milissegundos',async()=>{
  const ranges=[],ids=[];
  const count=await discoverSales(async path=>{
    const params=search(path),offset=Number(params.get('offset'));
    const start=Date.parse(params.get('order.date_created.from')),end=Date.parse(params.get('order.date_created.to'));
    if(!offset)ranges.push([start,end]);
    const total=end-start+1;
    return page(Array.from({length:Math.min(50,total-offset)},(_,i)=>{
      const time=end-offset-i;
      return {...order(time),date_created:iso(time)};
    }),total,offset);
  },'42',from,from+1000,async rows=>ids.push(...rows.map(row=>row.id)));
  assert.deepEqual(ranges,[[from,from+1000],[from+501,from+1000],[from,from+500]]);
  assert.equal(count,1001);
  assert.deepEqual(ids,Array.from({length:1001},(_,i)=>String(from+1000-i)));
});

test('recusa janelas inválidas e vendedor inválido antes da consulta',async()=>{
  for(const [start,end] of [[from,to+1],[to,from],[from,from],[0.5,to],[NaN,to],[from,Infinity]]){
    await assert.rejects(discoverSales(assert.fail,'42',start,end,assert.fail),/invalid_window/);
  }
  await assert.rejects(discoverSales(assert.fail,'42&seller=7',from,to,assert.fail),/invalid/);
});

test('valida vendedor inclusive em pedidos filtrados e rejeita lote com IDs ou data inválidos',async()=>{
  for(const changes of [{seller:{id:7},status:'pending'},{seller:null},{seller:{id:['42']}},{id:2**53},
    {id:'01'},{currency_id:'privado'},{pack_id:'8/9'},{shipping:{id:0}},{shipping:{id:2**53}},{date_created:null}]){
    await assert.rejects(discoverSales(async()=>page([order(1),{...order(2),...changes}]),'42',from,to,assert.fail),
      /ownership|invalid_order/);
  }
});

test('encerra em zero e falha em resposta inválida sem expor o corpo',async()=>{
  assert.equal(await discoverSales(async()=>page([]),'42',from,to,assert.fail),0);
  for(const response of [new Response('privado',{status:403}),new Response('privado'),Response.json({}),
    page([],1),page([order(1)],0),page([order(1)],2),page([],-1),page([],0,1),
    Response.json({paging:{total:0,limit:0,offset:0},results:[]})]){
    await assert.rejects(discoverSales(async()=>response,'42',from,to,assert.fail),/^Error: order_search_/);
  }
});

test('interrompe repetição, desvio de offset ou alteração do total entre páginas',async()=>{
  const first=Array.from({length:50},(_,i)=>order(i+1));
  for(const next of [page(first,100,50),page(first,100,0),page([order(51)],51,50)]){
    let calls=0,saves=0;
    await assert.rejects(discoverSales(async()=>++calls===1?page(first,100):next,'42',from,to,async()=>{saves++}),
      /order_search_/);
    assert.equal(calls,2);
    assert.equal(saves,1);
  }
});

test('interrompe excesso indivisível e divergência entre o total e as duas partes',async()=>{
  const full=Array.from({length:50},(_,i)=>order(i+1));
  for(const overloaded of [true,false]){
    let calls=0;
    await assert.rejects(discoverSales(async()=>{
      assert.ok(++calls<=3);
      return overloaded||calls===1?page(full,1001):page([]);
    },'42',from,from+1,assert.fail),/order_search_/);
    assert.equal(calls,overloaded?2:3);
  }
});

test('preserva zero e converte valores válidos sem inventar total para dados inválidos',async()=>{
  const amounts=['10.90',0,-1,'',false,{},2**53,undefined];
  const totals=[];
  await discoverSales(async()=>page(amounts.map((total_amount,i)=>({...order(i+1),total_amount}))),
    '42',from,to,async rows=>totals.push(...rows.map(row=>row.totalMinor)));
  assert.deepEqual(totals,[1090,0,null,null,null,null,null,null]);
});

test('avança por página inteiramente filtrada e para se o save falhar',async()=>{
  let calls=0;
  await assert.rejects(discoverSales(async()=>{
    const offset=calls++*50;
    return page(Array.from({length:50},(_,i)=>({...order(offset+i+1),status:offset?'paid':'pending'})),101,offset);
  },'42',from,to,async rows=>{
    assert.equal(rows.length,50);
    throw Error('save_failed');
  }),/save_failed/);
  assert.equal(calls,2);
});
