import test from 'node:test';
import assert from 'node:assert/strict';

test('worker routes listing edit commands to the provider edit operation',async()=>{
  const{provider}=await import('./providers/mercado-livre.ts');const calls=[];const replies=[
    {id:'MLB1',seller_id:7,status:'active',available_quantity:1,variations:[]},{},
    {id:'MLB1',seller_id:7,status:'paused',available_quantity:1,variations:[]}];
  const api=provider({seller:'7',token:'token',stockEnabled:true,listingEnabled:true,capabilities:['listing.edit']},
    async(url,init)=>{calls.push([url,init]);return Response.json(replies.shift())});
  await api.execute({kind:'status',listingId:'MLB1',status:'paused',idempotencyKey:'status-1'});
  assert.equal(JSON.parse(calls[1][1].body).status,'paused');
});
