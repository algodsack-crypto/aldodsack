import { test } from 'node:test';
import { deepStrictEqual, throws } from 'node:assert';
import { invoiceGroups } from './groups.ts';

test('um carrinho completo gera uma nota com todas as vendas',()=>{
  deepStrictEqual(invoiceGroups([{id:'1',pack_id:42},{id:'2',pack_id:42},{id:'3',pack_id:null}],
    new Map([[42,['1','2']]])),[{key:'pack:42',ids:['1','2']},{key:'order:3',ids:['3']}]);
});

test('impede faturar só parte de um carrinho',()=>{
  throws(()=>invoiceGroups([{id:'1',pack_id:42}],new Map([[42,['1','2']]])),/incomplete_pack/);
});
