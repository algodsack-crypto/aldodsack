import { test } from 'node:test';
import { deepStrictEqual, throws } from 'node:assert';
import { invoiceGroups, mapInBatches } from './groups.ts';

test('um carrinho completo gera uma nota com todas as vendas',()=>{
  deepStrictEqual(invoiceGroups([{id:'1',pack_id:42},{id:'2',pack_id:42},{id:'3',pack_id:null}],
    new Map([[42,['1','2']]])),[{key:'pack:42',ids:['1','2']},{key:'order:3',ids:['3']}]);
});

test('impede faturar só parte de um carrinho',()=>{
  throws(()=>invoiceGroups([{id:'1',pack_id:42}],new Map([[42,['1','2']]])),/incomplete_pack/);
});

test('limita consultas simultâneas sem alterar a ordem dos pedidos',async()=>{
  let active=0,max=0;
  const result=await mapInBatches([1,2,3,4,5],2,async value=>{
    active++;max=Math.max(max,active);
    await new Promise(resolve=>setTimeout(resolve,2));
    active--;return value*2;
  });
  deepStrictEqual(result,[2,4,6,8,10]);
  deepStrictEqual(max,2);
});
