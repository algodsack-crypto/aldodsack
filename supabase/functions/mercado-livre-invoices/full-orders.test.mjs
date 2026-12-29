import { test } from 'node:test';
import assert from 'node:assert/strict';
import {collectSales,fullOrder} from './full-orders.ts';

const order={id:22,seller:{id:3},status:'paid',currency_id:'BRL',date_created:'2026-12-29T00:30:00Z',
  shipping:{id:4,logistic_type:'fulfillment'},order_items:[{item:{id:'MLB99',variation_id:9},quantity:2,unit_price:12.95,sale_fee:2}]};
test('vendas só da própria conta, competência local, dinheiro em centavos e estorno',()=>{
  assert.throws(()=>fullOrder(order,'4'));
  const row=fullOrder(order,'3');
  assert.equal(row.day,'2026-12-28');
  assert.equal(row.is_full,true);
  assert.deepEqual(row.lines,[{id:'MLB99:9',qty:2,gross:2590,fee:400}]);
  assert.deepEqual(fullOrder({...order,status:'cancelled'},'3').lines,[]);
  assert.equal(fullOrder({...order,shipping:{id:4}},'3').is_full,null);
});
test('duas janelas sobrepostas não duplicam. Uma falha preserva o cursor',async()=>{
  const now=Date.parse(order.date_created);
  const page=()=>Response.json({results:[order],paging:{offset:0,total:1}});
  const batch=await collectSales('3',page,{},now);
  assert.equal(batch.orders.length,1);
  assert.deepEqual(batch.errors,[]);
  const result=await collectSales('3',()=>new Response('',{status:429}),batch.next,now+300000);
  assert.deepEqual(result.next,batch.next);
  assert.deepEqual(result.errors,['orders:429']);
});
