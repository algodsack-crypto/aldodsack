import test from 'node:test';
import assert from 'node:assert/strict';

const principal={id:'11111111-1111-4111-8111-111111111111',name:'Principal'};
const org='22222222-2222-4222-8222-222222222222',account='33333333-3333-4333-8333-333333333333';
const ordinary=(listing,store,node,quantity=84)=>({listing,variation:'',product:`MLBU${listing.slice(3)}`,locations:[
  {type:'seller_warehouse',store,node,quantity},
]});
async function request(body,deps={}){
  const{warehouseHandler}=await import('./runtime.ts');
  return warehouseHandler(new Request('https://example.test/functions/v1/mercado-livre-warehouses',{
    method:'POST',headers:{authorization:'Bearer fixture'},body:JSON.stringify({org,account,...body}),
  }),{
    authenticate:async()=>({actor:'user'}),warehouses:async()=>[principal],mapping:async()=>null,
    discover:async()=>[],save:async()=>{},...deps,
  });
}

test('warehouse endpoint rejects an unauthorized or foreign account before discovery',async()=>{
  let discovered=false;
  const response=await request({action:'status'},{authenticate:async()=>null,discover:async()=>{discovered=true;return[]}});
  assert.equal(response.status,403);assert.equal(discovered,false);assert.deepEqual(await response.json(),{});
});

test('a unique seller warehouse auto-maps Principal while Full stays read-only',async()=>{
  let saved;
  const response=await request({action:'status'},{discover:async()=>[
    ordinary('MLB1','1','seller-node'),
    {listing:'MLB2',variation:'',product:'MLBU2',locations:[
      {type:'seller_warehouse',store:'1',node:'seller-node',quantity:84},
      {type:'fulfillment',store:'9',node:'full-node',quantity:12},
    ]},
  ],save:async value=>{saved=value}});
  assert.equal(response.status,200);
  assert.deepEqual(saved,{org,account,warehouse:principal.id,store:'1',node:'seller-node',eligibleMappings:[
    {listing:'MLB1',variation:'',product:'MLBU1'},{listing:'MLB2',variation:'',product:'MLBU2'},
  ]});
  const data=await response.json();
  assert.equal(data.mode,'auto_mapped');
  assert.deepEqual(data.locations,[
    {type:'seller_warehouse',store:'1',node:'seller-node',quantity:84,writable:true},
    {type:'fulfillment',store:'9',node:'full-node',quantity:12,writable:false},
  ]);
});

test('a unique selling address auto-maps Principal as an ordinary writable location',async()=>{
  let saved;
  const response=await request({action:'status'},{discover:async()=>[{
    listing:'MLB1',variation:'',product:'MLBU1',locations:[
      {type:'selling_address',store:'selling_address',node:'default',quantity:84},
    ],
  }],save:async value=>{saved=value}});
  assert.equal(response.status,200);assert.equal((await response.json()).mode,'auto_mapped');
  assert.deepEqual(saved,{org,account,warehouse:principal.id,store:'selling_address',node:'default',eligibleMappings:[
    {listing:'MLB1',variation:'',product:'MLBU1'},
  ]});
});

test('multiple seller warehouses require an explicit live selection and never sum duplicate quantities',async()=>{
  const discoveries=[ordinary('MLB1','1','a',84),ordinary('MLB2','1','a',84),ordinary('MLB3','2','b',7)];
  let saved;
  const status=await request({action:'status'},{discover:async()=>discoveries});
  const data=await status.json();
  assert.equal(data.mode,'selection_required');
  assert.equal(data.locations.find(value=>value.node==='a').quantity,84);
  const stale=await request({action:'save',warehouse:principal.id,store:'3',node:'stale'},{discover:async()=>discoveries});
  assert.equal(stale.status,400);assert.deepEqual(await stale.json(),{error:'invalid_location'});
  const selected=await request({action:'save',warehouse:principal.id,store:'2',node:'b'},
    {discover:async()=>discoveries,save:async value=>{saved=value}});
  assert.equal(selected.status,200);assert.equal((await selected.json()).mode,'mapped');
  assert.deepEqual(saved.eligibleMappings,[{listing:'MLB3',variation:'',product:'MLBU3'}]);
});

test('zero ordinary locations reports a closed state and performs no save',async()=>{
  let saves=0;
  const response=await request({action:'status'},{discover:async()=>[{listing:'MLB9',variation:'',product:'MLBU9',locations:[
    {type:'fulfillment',store:'9',node:'full',quantity:3},
  ]}],save:async()=>{saves++}});
  assert.equal((await response.json()).mode,'no_writable_location');assert.equal(saves,0);
});

test('a stale persisted location is not reported as healthy',async()=>{
  const response=await request({action:'status'},{mapping:async()=>({warehouse:principal.id,warehouseName:'Principal',
    store:'old',node:'removed'}),discover:async()=>[ordinary('MLB1','1','current')]});
  const data=await response.json();
  assert.equal(data.mode,'auto_mapped');
  assert.equal(data.mapping.store,'1');assert.equal(data.mapping.node,'current');
});

test('a healthy location refreshes newly linked ordinary User Products',async()=>{
  let saved;
  const response=await request({action:'status'},{mapping:async()=>({warehouse:principal.id,warehouseName:'Principal',
    store:'1',node:'seller',eligibleMappings:[{listing:'MLB1',variation:'',product:'MLBU1'}]}),discover:async()=>[
      ordinary('MLB1','1','seller'),ordinary('MLB2','1','seller'),
    ],save:async value=>{saved=value}});
  assert.equal((await response.json()).mode,'mapped');
  assert.deepEqual(saved.eligibleMappings,[
    {listing:'MLB1',variation:'',product:'MLBU1'},{listing:'MLB2',variation:'',product:'MLBU2'},
  ]);
});

test('discovery skips legacy listings but preserves valid User Products in a mixed account',async()=>{
  const{discoverWarehouseLocations}=await import('./runtime.ts');
  const result=await discoverWarehouseLocations([
    {listing:'MLB1',variation:''},{listing:'MLB2',variation:'11'},
  ],async(listing)=>{if(listing==='MLB1')throw Error('unsupported_stock');return{
    product:'MLBU2',locations:[{type:'seller_warehouse',store:'1',node:'seller',quantity:5}],
  }});
  assert.deepEqual(result,[{listing:'MLB2',variation:'11',product:'MLBU2',
    locations:[{type:'seller_warehouse',store:'1',node:'seller',quantity:5}]}]);
});
