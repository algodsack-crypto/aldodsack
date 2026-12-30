import {test} from 'node:test';
import assert from 'node:assert/strict';
import {syncFull,finishFull} from './full-sync.ts';
import {dayOf} from './full-orders.ts';

test('FULL alterna os 32 saldos e só registra falha de movimentação quando há uma consulta real',async()=>{
  const codes=Array.from({length:32},(_,i)=>'SKU'+(100+i));
  const today=dayOf(Date.now());
  const initial={through:Date.now()-60000,reportDay:today,lastOps:today,opsByCode:{SKU100:today}};
  let state=initial,log,limited=true,failStock=false;
  const reports=[],stocks=[];
  const db=async(strings,...args)=>{
    const sql=strings.join('?');
    if(sql.startsWith('select i.inventory')){
      assert.match(sql,/order by i.inventory<=\?,i.inventory limit 16/);
      const first=codes.indexOf(args.at(-1))+1;
      return [...codes.slice(first),...codes.slice(0,first)].slice(0,16).map(inventory=>({inventory}));
    }
    if(sql.startsWith('select 1 from ml_private.full_control'))return [{}];
    if(sql.startsWith('update ml_private.full_control set cursor_state='))state=args[0];
    if(sql.startsWith('with done as'))log={notices:args[0],errors:args.at(-1)};
    return [];
  };
  db.json=value=>value;
  db.begin=run=>run(db);
  const api=async path=>{
    const {pathname,searchParams}=new URL(path,'https://example.invalid');
    if(pathname.startsWith('/inventories/')){
      const inventory_id=pathname.split('/')[2];
      stocks.push(inventory_id);
      if(failStock&&inventory_id==='SKU100')return new Response(null,{status:503});
      return Response.json({inventory_id,total:1,available_quantity:1,not_available_quantity:0});
    }
    if(pathname.endsWith('/replenishment'))return Response.json({seller_id:42,paging:{offset:0,limit:20,total:0},results:[]});
    if(pathname==='/stock/fulfillment/operations/search'){
      reports.push(searchParams.get('inventory_id'));
      if(limited)return new Response(null,{status:429,headers:{'Retry-After':'3600'}});
      return Response.json({paging:{total:0,scroll:null},results:[]});
    }
    assert.equal(pathname,'/orders/search');
    return Response.json({paging:{offset:0,total:0},results:[]});
  };
  async function run(){
    const result=await syncFull(db,'org','acct','cycle','42',api,state);
    await finishFull(db,'cycle',result);
    return result;
  }
  assert.equal((await run()).total,16);
  assert.deepEqual(reports,['SKU101']);
  assert.deepEqual(log,{notices:['operations:429'],errors:1});
  const until=state.opsUntil;
  assert.ok(until>Date.now()+3500000);
  assert.equal((await run()).total,16);
  assert.deepEqual(log,{notices:['operations:429'],errors:0});
  assert.deepEqual(stocks.slice().sort(),codes);
  failStock=true;
  assert.equal((await run()).total,15);
  assert.deepEqual(log,{notices:['stock:503','operations:429'],errors:1});
  assert.equal(state.opsUntil,until);
  assert.equal(state.opsFailures,1);
  assert.deepEqual(state.opsByCode,initial.opsByCode);
  assert.equal(reports.length,1);
  limited=false;
  state.opsUntil=Date.now()-1;
  await run();
  assert.deepEqual(reports,['SKU101','SKU116']);
  assert.deepEqual(log,{notices:[],errors:0});
  assert.equal(state.opsUntil,undefined);
  assert.equal(state.opsFailures,undefined);
  assert.ok(state.opsByCode.SKU116.startsWith(today));
});
