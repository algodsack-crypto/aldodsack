import { test } from 'node:test';
import { deepStrictEqual } from 'node:assert';
import { existingInvoiceState, invoiceGroups, mapInBatches } from './groups.ts';

test('um carrinho completo gera uma nota com todas as vendas',()=>{
  deepStrictEqual(invoiceGroups([{id:'1',pack_id:42},{id:'2',pack_id:42},{id:'3',pack_id:null}],
    new Map([[42,['1','2']]])),[{key:'pack:42',ids:['1','2'],complete:true},{key:'order:3',ids:['3'],complete:true}]);
});

test('isola carrinho incompleto sem bloquear as demais vendas',()=>{
  deepStrictEqual(invoiceGroups([{id:'1',pack_id:42},{id:'3',pack_id:null}],new Map([[42,['1','2']]])),
    [{key:'pack:42',ids:['1'],complete:false},{key:'order:3',ids:['3'],complete:true}]);
});

test('não atribui uma NF-e a todos os pedidos quando só parte do carrinho tem documento',()=>{
  deepStrictEqual(existingInvoiceState([null,null]),'none');
  deepStrictEqual(existingInvoiceState([{id:5},null]),'partial');
  deepStrictEqual(existingInvoiceState([{id:5},{id:6}]),'divergent');
  deepStrictEqual(existingInvoiceState([{id:5},{id:5}]),'complete');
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

test('exige os mesmos pedidos do carrinho, sem omissões, duplicatas ou vendas de outro grupo',()=>{
  const orders=[{id:'1',pack_id:42},{id:'2',pack_id:42},{id:'3',pack_id:43}];
  for(const members of [['1'],['1','1'],['1','3'],['1','2','3']]){
    deepStrictEqual(invoiceGroups(orders,new Map([[42,members],[43,['3']]])),[
      {key:'pack:42',ids:['1','2'],complete:false},{key:'pack:43',ids:['3'],complete:true},
    ]);
  }
});
