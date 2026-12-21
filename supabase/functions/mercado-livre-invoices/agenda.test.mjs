import {test} from 'node:test';
import {deepStrictEqual,throws} from 'node:assert';
import {shipmentSchedule} from './agenda.ts';

test('usa o prazo de despacho, não a estimativa de entrega, e valida o dono',()=>{
  const shipment={id:55,sender_id:12,status:'ready_to_ship',substatus:'buffered',
    lead_time:{estimated_handling_limit:{date:'2026-12-22T14:00:00-03:00'},buffering:{date:'2026-12-22T10:00:00-03:00'}},
    shipping_option:{estimated_delivery_time:{date:'2026-12-25T00:00:00-03:00'}}};
  deepStrictEqual(shipmentSchedule(shipment,'55','12'),{dispatchAt:'2026-12-22T17:00:00.000Z',
    labelAt:'2026-12-22T13:00:00.000Z',shipmentStatus:'ready_to_ship',shipmentSubstatus:'buffered'});
  throws(()=>shipmentSchedule(shipment,'55','13'),/ownership/);
});
