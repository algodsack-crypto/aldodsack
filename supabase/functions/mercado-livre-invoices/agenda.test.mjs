import {test} from 'node:test';
import {deepStrictEqual,throws} from 'node:assert';
import {shipmentSchedule,slaDeadline,shipmentDispatched} from './agenda.ts';

test('lê a liberação da etiqueta e valida o dono',()=>{
  const shipment={id:55,sender_id:12,status:'ready_to_ship',substatus:'buffered',
    logistic_type:'drop_off',
    lead_time:{estimated_handling_limit:{date:'2026-12-22T14:00:00-03:00'},buffering:{date:'2026-12-22T10:00:00-03:00'}},
    shipping_option:{estimated_delivery_time:{date:'2026-12-25T00:00:00-03:00'}}};
  deepStrictEqual(shipmentSchedule(shipment,'55','12'),{labelAt:'2026-12-22T13:00:00.000Z',
    shipmentStatus:'ready_to_ship',shipmentSubstatus:'buffered',logisticType:'drop_off'});
  throws(()=>shipmentSchedule(shipment,'55','13'),/ownership/);
  deepStrictEqual(shipmentSchedule({id:56,logistic:{type:'fulfillment'}},'56','12').logisticType,'fulfillment');
  deepStrictEqual(shipmentSchedule({id:57,shipping_option:{logistic_type:'fulfillment'}},'57','12').logisticType,'fulfillment');
});

test('usa a data prometida pelo SLA atual e rejeita datas inválidas',()=>{
  deepStrictEqual(slaDeadline({expected_date:'2026-12-22T18:00:00-03:00'}),'2026-12-22T21:00:00.000Z');
  deepStrictEqual(slaDeadline({expected_date:null}),null);
  deepStrictEqual(slaDeadline({expected_date:'inválida'}),null);
});

test('identifica postagem na agência mesmo antes do status shipped',()=>{
  for(const substatus of ['in_hub','picked_up','dropped_off'])
    deepStrictEqual(shipmentDispatched('ready_to_ship',substatus),true);
  deepStrictEqual(shipmentDispatched('ready_to_ship','printed'),false);
  deepStrictEqual(shipmentDispatched('ready_to_ship','in_packing_list'),false);
  deepStrictEqual(shipmentDispatched('shipped',null),true);
  deepStrictEqual(shipmentDispatched('cancelled',null),false);
});
