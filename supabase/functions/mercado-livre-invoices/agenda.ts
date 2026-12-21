type Shipment={id:number;sender_id?:number;status?:string;substatus?:string;
  lead_time?:{estimated_handling_limit?:{date?:string};buffering?:{date?:string}}};

export function shipmentSchedule(value:Shipment,shipmentId:string,seller:string){
  if(String(value.id)!==shipmentId||(value.sender_id!=null&&String(value.sender_id)!==seller))throw Error('shipment_ownership');
  const date=(input?:string)=>input&&!Number.isNaN(Date.parse(input))?new Date(input).toISOString():null;
  return {dispatchAt:date(value.lead_time?.estimated_handling_limit?.date),
    labelAt:date(value.lead_time?.buffering?.date),shipmentStatus:value.status??null,
    shipmentSubstatus:value.substatus??null};
}
