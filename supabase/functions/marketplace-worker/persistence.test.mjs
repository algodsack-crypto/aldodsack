import test from'node:test';import assert from'node:assert/strict';
test('shipment and rejected return establish actor context and persist only allowed ordered statuses',async()=>{
 const{imports}=await import('./persistence.ts');const calls=[];const sql=async(strings,...values)=>{const text=strings.join('?');calls.push({text,values});
  return text.includes('listing_mappings')?[{variation_id:'variation'}]:[]};sql.json=value=>value;
 const writer=imports(sql,{org:'org',account:'account',actor:'actor',warehouse:'warehouse',channel:'ML',providerLabel:'Mercado Livre'});
 await writer.shipment('order',{id:'shipment',orderId:'order',status:'failed',substatus:null,tracking:null,carrier:null,
  updatedAt:'2026-11-29T00:00:00Z',providerStatus:'cancelled',reviewRequired:false});
 await writer.returnRecord({id:'return',orderId:'order',status:'rejected',reason:'seller_rejected',createdAt:'2026-11-29T00:00:00Z',
  updatedAt:'2026-11-29T00:01:00Z',providerStatus:'cancelled',reviewRequired:false,
  lines:[{listingId:'MLB1',variationId:'',quantity:1}]});
 const actorIndexes=calls.flatMap((call,index)=>call.text.includes("set_config('request.jwt.claim.sub'")?[index]:[]);
 const shipmentIndex=calls.findIndex(call=>call.text.includes('record_marketplace_shipment_event'));
 const returnCalls=calls.filter(call=>call.text.includes('record_return_event'));
 assert.ok(actorIndexes.some(index=>index<shipmentIndex));assert.ok(actorIndexes.some(index=>index<calls.indexOf(returnCalls[0])));
 assert.deepEqual(returnCalls.map(call=>call.values.at(-1).status),['requested','authorized','in_transit','received','inspected','rejected']);
});

test('Shopee pending order imports through the Task4 pending state',async()=>{
 const{imports}=await import('./persistence.ts');const calls=[];const sql=async(strings,...values)=>{const text=strings.join('?');calls.push({text,values});
  if(text.includes('new_snapshot'))return[{fresh:true}];if(text.includes('listing_mappings'))return[{variation_id:'variation'}];
  if(text.includes('stock_balances'))return[{available:5}];return[]};sql.json=value=>value;
 const writer=imports(sql,{org:'org',account:'account',actor:'actor',warehouse:'warehouse',channel:'Shopee',providerLabel:'Shopee'});
 await writer.order({id:'S1',status:'pending',updatedAt:'2026-11-29T00:00:00Z',currency:'BRL',payments:[],refunds:[],shipment:null,
  lines:[{listingId:'1',variationId:'2',quantity:1,unitPriceMinor:1250}]});
 const snapshots=calls.filter(call=>call.text.includes('ingest_order_snapshot')).map(call=>call.values.at(-1));
 assert.deepEqual(snapshots.map(value=>value.status),['pending']);assert.equal(snapshots[0].items[0].total_minor,1250);
});

test('later order snapshot advances from stored Task4 state without replaying pending',async()=>{
 const{imports}=await import('./persistence.ts');const calls=[];const sql=async(strings,...values)=>{const text=strings.join('?');calls.push({text,values});
  if(text.includes('new_snapshot'))return[{fresh:true}];if(text.includes('from orders where'))return[{status:'paid'}];
  if(text.includes('listing_mappings'))return[{variation_id:'variation'}];if(text.includes('stock_balances'))return[{available:5}];return[]};sql.json=value=>value;
 const writer=imports(sql,{org:'org',account:'account',actor:'actor',warehouse:'warehouse',channel:'Shopee',providerLabel:'Shopee'});
 await writer.order({id:'S2',status:'shipped',updatedAt:'2026-11-29T01:00:00Z',currency:'BRL',payments:[],refunds:[],shipment:null,
  lines:[{listingId:'1',variationId:'2',quantity:1,unitPriceMinor:1250}]});
 assert.deepEqual(calls.filter(call=>call.text.includes('ingest_order_snapshot')).map(call=>call.values.at(-1).status),['shipped']);
});

test('review-required order, shipment and return create review records without false canonical events',async()=>{
 const{imports}=await import('./persistence.ts');const calls=[];const sql=async(strings,...values)=>{const text=strings.join('?');calls.push({text,values});
  if(text.includes('new_snapshot'))return[{fresh:true}];return[]};sql.json=value=>value;
 const writer=imports(sql,{org:'org',account:'account',actor:'actor',warehouse:'warehouse',channel:'ML',providerLabel:'Mercado Livre'});
 await writer.order({id:'O1',status:'review_required',updatedAt:'2026-11-29T00:00:00Z',currency:'BRL',payments:[],refunds:[],shipment:null,lines:[]});
 await writer.shipment('O1',{id:'S1',orderId:'O1',status:null,substatus:null,tracking:null,carrier:null,
  updatedAt:'2026-11-29T00:01:00Z',providerStatus:'mystery',reviewRequired:true});
 await writer.returnRecord({id:'R1',orderId:'O1',status:null,reason:null,createdAt:null,updatedAt:'2026-11-29T00:02:00Z',
  providerStatus:'mystery',reviewRequired:true,lines:[]});
 const reviews=calls.filter(call=>call.text.includes('record_marketplace_review')).map(call=>call.values.at(-1));
 assert.deepEqual(reviews.map(value=>value.kind),['order','shipment','return']);
 assert.equal(calls.some(call=>call.text.includes('ingest_order_snapshot')),false);
 assert.equal(calls.some(call=>call.text.includes('record_marketplace_shipment_event')),false);
 assert.equal(calls.some(call=>call.text.includes('record_return_event')),false);
});

test('an unmapped order is retained for review without blocking later inbox work',async()=>{
 const{imports}=await import('./persistence.ts');const calls=[];const sql=async(strings,...values)=>{const text=strings.join('?');calls.push({text,values});
  if(text.includes('new_snapshot'))return[{fresh:true}];return[]};sql.json=value=>value;
 const writer=imports(sql,{org:'org',account:'account',actor:'actor',warehouse:'warehouse',channel:'ML',providerLabel:'Mercado Livre'});
 await writer.order({id:'O-UNMAPPED',status:'paid',providerStatus:'paid',reviewRequired:false,
  updatedAt:'2026-12-14T13:00:00Z',currency:'BRL',payments:[],refunds:[],shipment:null,
  lines:[{listingId:'MLB-NOT-LINKED',variationId:'',quantity:1,unitPriceMinor:2500}]});
 const reviews=calls.filter(call=>call.text.includes('record_marketplace_review')).map(call=>call.values.at(-1));
 assert.equal(reviews.length,1);assert.equal(reviews[0].provider_status,'unmapped_line');
 assert.equal(reviews[0].payload.providerStatus,'paid');
 assert.equal(calls.some(call=>call.text.includes('ingest_order_snapshot')),false);
});

test('an order without enough ERP stock is retained for review without blocking the inbox',async()=>{
 const{imports}=await import('./persistence.ts');const calls=[];const sql=async(strings,...values)=>{const text=strings.join('?');calls.push({text,values});
  if(text.includes('new_snapshot'))return[{fresh:true}];if(text.includes('listing_mappings'))return[{variation_id:'variation'}];
  if(text.includes('stock_balances'))return[{available:0}];return[]};sql.json=value=>value;
 const writer=imports(sql,{org:'org',account:'account',actor:'actor',warehouse:'warehouse',channel:'ML',providerLabel:'Mercado Livre'});
 await writer.order({id:'O-SHORT',status:'pending',providerStatus:'pending',reviewRequired:false,updatedAt:'2026-12-14T14:00:00Z',
  currency:'BRL',payments:[],refunds:[],shipment:null,
  lines:[{listingId:'MLB1',variationId:'',quantity:2,unitPriceMinor:2500}]});
 const reviews=calls.filter(call=>call.text.includes('record_marketplace_review')).map(call=>call.values.at(-1));
 assert.equal(reviews.length,1);assert.equal(reviews[0].provider_status,'insufficient_stock');
 assert.equal(calls.some(call=>call.text.includes('stock_balances')&&call.text.includes('for update')),true);
 assert.equal(calls.some(call=>call.text.includes('ingest_order_snapshot')),false);
});

test('captured payment follows the allowed pending, authorized and captured path',async()=>{
 const{imports}=await import('./persistence.ts');const calls=[];const sql=async(strings,...values)=>{const text=strings.join('?');calls.push({text,values});
  if(text.includes('new_snapshot'))return[{fresh:true}];if(text.includes('listing_mappings'))return[{variation_id:'variation'}];
  if(text.includes('stock_balances'))return[{available:5}];return[]};sql.json=value=>value;
 const writer=imports(sql,{org:'org',account:'account',actor:'actor',warehouse:'warehouse',channel:'ML',providerLabel:'Mercado Livre'});
 await writer.order({id:'O-PAY',status:'paid',providerStatus:'paid',reviewRequired:false,updatedAt:'2026-12-14T14:00:00Z',
  currency:'BRL',refunds:[],shipment:null,lines:[{listingId:'MLB1',variationId:'',quantity:1,unitPriceMinor:2500}],
  payments:[{id:'P1',status:'captured',amountMinor:2500,currency:'BRL',occurredAt:'2026-12-14T13:59:00Z'}]});
 const payments=calls.filter(call=>call.text.includes('record_payment_event')).map(call=>call.values.at(-1));
 assert.deepEqual(payments.map(value=>[value.event_id,value.status]),[
  ['ML:P1:pending:financial-v2:2026-12-14T14:00:00Z','pending'],
  ['ML:P1:authorized:financial-v2:2026-12-14T14:00:00Z','authorized'],
  ['ML:P1:captured:financial-v2:2026-12-14T14:00:00Z','captured'],
 ]);
 assert.equal(calls.some(call=>call.text.includes('refresh_order_financial_lines')),true);
});

test('financial replay skips a refund that is already recorded',async()=>{
 const{imports}=await import('./persistence.ts');const calls=[];const sql=async(strings,...values)=>{const text=strings.join('?');calls.push({text,values});
  if(text.includes('new_snapshot'))return[{fresh:true}];if(text.includes('listing_mappings'))return[{variation_id:'variation'}];
  if(text.includes('stock_balances'))return[{available:5}];if(text.includes('refund_exists from order_payments'))return[{refunded_minor:2500,refund_exists:true}];return[]};sql.json=value=>value;
 const writer=imports(sql,{org:'org',account:'account',actor:'actor',warehouse:'warehouse',channel:'ML',providerLabel:'Mercado Livre'});
 await writer.order({id:'O-REFUND',status:'paid',providerStatus:'paid',reviewRequired:false,updatedAt:'2026-12-14T14:00:00Z',
  currency:'BRL',shipment:null,lines:[{listingId:'MLB1',variationId:'',quantity:1,unitPriceMinor:2500}],
  payments:[{id:'P1',status:'refunded',amountMinor:2500,currency:'BRL',occurredAt:'2026-12-14T13:59:00Z'}],
  refunds:[{id:'R1',paymentId:'P1',amountMinor:2500,occurredAt:'2026-12-14T14:00:00Z'}]});
 const paymentEvents=calls.filter(call=>call.text.includes('record_payment_event')).map(call=>call.values.at(-1));
 assert.equal(paymentEvents.some(value=>value.refund),false);
 assert.equal(calls.some(call=>call.text.includes('record_marketplace_review')),false);
});

test('invalid provider refund is retained for review without blocking the order replay',async()=>{
 const{imports}=await import('./persistence.ts');const calls=[];const sql=async(strings,...values)=>{const text=strings.join('?');calls.push({text,values});
  if(text.includes('new_snapshot'))return[{fresh:true}];if(text.includes('listing_mappings'))return[{variation_id:'variation'}];
  if(text.includes('stock_balances'))return[{available:5}];if(text.includes('refund_exists from order_payments'))return[{refunded_minor:0,refund_exists:false}];return[]};sql.json=value=>value;
 const writer=imports(sql,{org:'org',account:'account',actor:'actor',warehouse:'warehouse',channel:'ML',providerLabel:'Mercado Livre'});
 await writer.order({id:'O-BAD-REFUND',status:'paid',providerStatus:'paid',reviewRequired:false,updatedAt:'2026-12-14T14:00:00Z',
  currency:'BRL',shipment:null,lines:[{listingId:'MLB1',variationId:'',quantity:1,unitPriceMinor:2500}],
  payments:[{id:'P1',status:'refunded',amountMinor:2500,currency:'BRL',occurredAt:'2026-12-14T13:59:00Z'}],
  refunds:[{id:'R1',paymentId:'P1',amountMinor:3000,occurredAt:'2026-12-14T14:00:00Z'}]});
 const reviews=calls.filter(call=>call.text.includes('record_marketplace_review')).map(call=>call.values.at(-1));
 assert.equal(reviews.length,1);assert.equal(reviews[0].provider_status,'invalid_refund');
 assert.equal(calls.filter(call=>call.text.includes('record_payment_event')).some(call=>call.values.at(-1).refund),false);
});

test('an existing order keeps its historical SKU mapping when the listing was relinked',async()=>{
 const{imports}=await import('./persistence.ts');const calls=[];const sql=async(strings,...values)=>{const text=strings.join('?');calls.push({text,values});
  if(text.includes('new_snapshot'))return[{fresh:true}];
  if(text.includes('from orders where'))return[{id:'order-id',status:'paid'}];
  if(text.includes('from order_items where'))return[{variation_id:'historical-variation'}];
  if(text.includes('listing_mappings'))return[{variation_id:'current-variation'}];return[]};sql.json=value=>value;
 await imports(sql,{org:'org',account:'account',actor:'actor',warehouse:'warehouse',channel:'ML',providerLabel:'Mercado Livre'}).order({
  id:'order',status:'paid',providerStatus:'paid',updatedAt:'2026-12-14T14:00:00Z',reviewRequired:false,
  currency:'BRL',refunds:[],shipment:null,lines:[{listingId:'MLB1',variationId:'',quantity:1,unitPriceMinor:2500}],payments:[]});
 const snapshot=calls.find(call=>call.text.includes('refresh_order_financial_lines')).values.at(-1);
 assert.equal(snapshot.items[0].variation_id,'historical-variation');
 assert.equal(calls.some(call=>call.text.includes('listing_mappings')),false);
});

test('missing, null and blank ML statuses only emit explicit review records',async()=>{
 const{imports}=await import('./persistence.ts');const calls=[];const sql=async(strings,...values)=>{calls.push({text:strings.join('?'),values});return[]};sql.json=value=>value;
 const writer=imports(sql,{org:'org',account:'account',actor:'actor',warehouse:'warehouse',channel:'ML',providerLabel:'Mercado Livre'});
 const cases=[[null,'status_missing'],[null,'status_null'],['  ','status_blank']];let index=0;
 for(const[providerStatus,reviewReason]of cases){index++;await writer.shipment('O1',{id:`S${index}`,orderId:'O1',status:null,
  substatus:null,tracking:null,carrier:null,updatedAt:`2026-11-29T00:0${index}:00Z`,providerStatus,reviewRequired:true,reviewReason});
  await writer.returnRecord({id:`R${index}`,orderId:'O1',status:null,reason:null,createdAt:null,
   updatedAt:`2026-11-29T01:0${index}:00Z`,providerStatus,reviewRequired:true,reviewReason,lines:[]})}
 const reviews=calls.filter(call=>call.text.includes('record_marketplace_review')).map(call=>call.values.at(-1));
 assert.deepEqual(reviews.map(value=>value.provider_status),['status_missing','status_missing','status_null','status_null','status_blank','status_blank']);
 assert.equal(calls.some(call=>call.text.includes('record_marketplace_shipment_event')||call.text.includes('record_return_event')),false);
});
