type Shipment={id:number;sender_id?:number;status?:string;substatus?:string;
  logistic?:{type?:string};logistic_type?:string;shipping_option?:{logistic_type?:string};
  lead_time?:{buffering?:{date?:string}}};

export function shipmentDispatched(status:string|null,substatus:string|null){
  return ['shipped','delivered','returned','not_delivered'].includes(status??'')||
    ['in_hub','picked_up','dropped_off'].includes(substatus??'');
}

export function shipmentSchedule(value:Shipment,shipmentId:string,seller:string){
  if(String(value.id)!==shipmentId||(value.sender_id!=null&&String(value.sender_id)!==seller))throw Error('shipment_ownership');
  const date=(input?:string)=>input&&!Number.isNaN(Date.parse(input))?new Date(input).toISOString():null;
  return {labelAt:date(value.lead_time?.buffering?.date),shipmentStatus:value.status??null,
    shipmentSubstatus:value.substatus??null,logisticType:value.logistic?.type??value.logistic_type??value.shipping_option?.logistic_type??''};
}

export function slaDeadline(value:{expected_date?:string|null}){
  const date=value.expected_date;
  return date&&!Number.isNaN(Date.parse(date))?new Date(date).toISOString():null;
}
