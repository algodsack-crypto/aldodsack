import test from'node:test';import assert from'node:assert/strict';
test('reconciliation reads provider stock and creates conflict without writing',async()=>{const{reconcileShopeeStock}=await import('./shopee-runtime.ts');
 let writes=0,finished;const api={stockSnapshot:async()=>[{variationId:'2',available:9}],stock:async()=>{writes++}};
 await reconcileShopeeStock({id:'j',job_kind:'reconcile',external_listing_id:'1',external_variation_id:'2',source_version:7,
  desired_quantity:4,idempotency_key:'k'},api,async()=>({allowed:true,sourceVersion:7,desiredQuantity:4}),async value=>{finished=value});
 assert.equal(writes,0);assert.equal(finished.outcome,'conflict');assert.equal(finished.observedQuantity,9)});

test('stock_write uses guarded central quantity and verifies readback',async()=>{const{reconcileShopeeStock}=await import('./shopee-runtime.ts');
 let writes=0,quantity;const api={stockSnapshot:async()=>[{variationId:'2',available:writes?4:9}],stock:async payload=>{writes++;quantity=payload.stock_list[0].normal_stock}};
 const phases=[];let finished;await reconcileShopeeStock({id:'j',job_kind:'stock_write',external_listing_id:'1',external_variation_id:'2',source_version:7,
  desired_quantity:4,idempotency_key:'k'},api,async(_job,phase)=>{phases.push(phase);return{allowed:true,sourceVersion:7,desiredQuantity:4}},async value=>{finished=value});
 assert.equal(writes,1);assert.equal(quantity,4);assert.deepEqual(phases,['before','after']);assert.equal(finished.outcome,'confirmed')});

test('continuations bind scan id and cursor',async()=>{const{continuationKey}=await import('./shopee-runtime.ts');
 assert.notEqual(continuationKey('scan-a','orders','20'),continuationKey('scan-b','orders','20'));
 assert.notEqual(continuationKey('scan-a','orders','20'),continuationKey('scan-a','orders','40'))});

test('unknown listing outcome never creates twice and recovery scans every page by merchant sku',async()=>{const{createShopeeListingWithStore:createShopeeListing}=await import('./shopee-runtime.ts');
 let creates=0,createdPayload;const calls=[];const store={reserve:async()=>({status:'pending',externalId:null}),markUnknown:async()=>calls.push('unknown'),
  confirm:async id=>calls.push('confirm:'+id)};const api={createListing:async payload=>{createdPayload=payload;creates++;throw Error('timeout')},
  catalog:async cursor=>!creates?{items:[],cursor:null}:cursor?{items:[{id:'42'}],cursor:null}:{items:[{id:'41'}],cursor:'next'},
  listing:async id=>({id:String(id),title:'Caneca',merchantSku:Number(id)===42?'merchant-create-key':'other'})};
 const result=await createShopeeListing(store,api,{item_name:'Caneca',category_id:1},'create-key');
 assert.equal(result.id,'42');assert.equal(creates,1);assert.equal(createdPayload.item_sku,'merchant-create-key');assert.deepEqual(calls,['unknown','confirm:42']);
 const unknown={...store,reserve:async()=>({status:'unknown',externalId:null})};
 await assert.rejects(createShopeeListing(unknown,{...api,catalog:async()=>({items:[],cursor:null})},{item_name:'Caneca',category_id:1},'create-key'),/outcome_unknown/);
 assert.equal(creates,1)});

test('create command uses the durable reservation and timeout retry never duplicates',async()=>{const{executeShopeeListingCommand}=await import('./shopee-runtime.ts');
 let creates=0,state='pending';const store={reserve:async()=>({status:state,externalId:null}),markUnknown:async()=>{state='unknown'},confirm:async()=>{}};
 const api={createListing:async()=>{creates++;throw Error('timeout')},catalog:async()=>({items:[],cursor:null}),listing:async()=>{throw Error('missing')}};
 const command={kind:'create',listingId:'',payload:{item_name:'Caneca',category_id:1},idempotencyKey:'caller-key'};
 await assert.rejects(executeShopeeListingCommand(store,api,command),/outcome_unknown/);
 await assert.rejects(executeShopeeListingCommand(store,api,command),/outcome_unknown/);
 assert.equal(creates,1);
});

test('refresh lease permits one provider call and rejects stale completion',async()=>{const{refreshShopeeGrant}=await import('./shopee-runtime.ts');
 let calls=0,owner=null;const store={claim:async lock=>owner?(false):(owner=lock,true),complete:async lock=>lock===owner&&false,release:async()=>{}};
 await assert.rejects(refreshShopeeGrant(store,{accessToken:'old',refreshToken:'r',shopId:1,expiresAt:'2020-01-01T00:00:00Z'},async()=>{calls++;return{accessToken:'new',refreshToken:'r2',shopId:1,expiresAt:'2030-01-01T00:00:00Z'}}),/refresh_superseded/);
 assert.equal(calls,1)});
