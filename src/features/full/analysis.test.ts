import { expect,it } from 'vitest';
import { analyze,day,finances } from './analysis';
import type { Data } from './types';

function fixture(){
  return {now:'2026-12-29T02:00:00Z',since:'2026-12-01',settings:{period:7,days:30,safety:0,lead:0},
    items:[{id:'a',mapped:'sku',inventory:'x',local:300,available:20,details:{},history:[]}],
    sales:[{id:'a',day:'2026-12-28',full:true,qty:70,gross:7000,fee:500}],shipments:[],tickets:[]} as unknown as Data;
}
it('calcula a meta por dia de Brasília e exclui as rupturas conhecidas',()=>{
  const data=fixture();
  expect(day(data.now)).toBe('2026-12-28');
  expect(analyze(data)[0]).toMatchObject({send:280,daily:10,coverage:2,risk:'critical'});
  data.items[0].history=[{start:'2026-12-22',end:'2026-12-28',sold:70,out:2}];
  expect(analyze(data)[0]).toMatchObject({send:300,daily:14,need:400});
});
it('não repete um estoque remoto nem ultrapassa o saldo local de anúncios vinculados',()=>{
  const data=fixture();
  data.items.push({...data.items[0],id:'b'},{...data.items[0],id:'c',inventory:'y'});
  data.sales.push({...data.sales[0],id:'c'});
  expect(analyze(data).map(i=>i.send)).toEqual([280,0,20]);
});
it('abate rascunhos e o saldo a receber sem duplicar o já conferido',()=>{
  const data=fixture();
  data.shipments=[{status:'transit',history:[],lines:[{id:'a',qty:80,received:10}]},
    {status:'draft',history:[],lines:[{id:'a',qty:10}]}] as unknown as Data['shipments'];
  expect(analyze(data)[0]).toMatchObject({send:200,transit:70,planned:10});
  data.items[0].restricted=true;
  expect(analyze(data)[0].send).toBeNull();
});
it('mantém lucro desconhecido até ter custos e taxas',()=>{
  const data=fixture();
  expect(finances(data,30)[0].profit).toBeNull();
  data.items[0].cost=50;
  expect(finances(data,30)[0].profit).toBe(3000);
  data.sales[0].fee=null;
  expect(finances(data,30)[0].profit).toBeNull();
});
