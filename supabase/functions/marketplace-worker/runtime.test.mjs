import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Mercado Livre inbox is claimed before stock reconciliation', async () => {
  const source = await readFile(new URL('./runtime.ts', import.meta.url), 'utf8');
  const inboxClaim = source.indexOf("ml_private.claim_jobs(${worker},1,'ML')");
  const reconciliationClaim = source.indexOf('workReconciliation(db,vault,settings,http,worker');
  assert.notEqual(inboxClaim, -1);
  assert.notEqual(reconciliationClaim, -1);
  assert.ok(inboxClaim < reconciliationClaim,
    'pedidos do Mercado Livre devem ser processados antes da reconciliação de estoque');
});

test('Mercado Livre reconciliation resolves only a persisted ordinary User Product location',async()=>{
  const{resolveMercadoLivreStockTarget}=await import('./ml-stock-target.ts');let values;
  const db=async(_parts,...args)=>{values=args;return[{product:'MLBU1',store:'1',node:'seller-node'}]};
  assert.deepEqual(await resolveMercadoLivreStockTarget(db,{
    organization_id:'org',account_id:'account',external_listing_id:'MLB1',external_variation_id:'11',
  }),{product:'MLBU1',store:'1',node:'seller-node',variation:'11'});
  assert.deepEqual(values,['org','account','MLB1','11']);
});

test('Mercado Livre reconciliation fails closed for Full or an unmapped seller location',async()=>{
  const{resolveMercadoLivreStockTarget}=await import('./ml-stock-target.ts');
  await assert.rejects(resolveMercadoLivreStockTarget(async()=>[],{
    organization_id:'org',account_id:'account',external_listing_id:'MLB5139675593',external_variation_id:'',
  }),/unmapped_location/);
});

test('Mercado Livre reconciliation reads the exact mapped selling address quantity',async()=>{
  const{mappedMercadoLivreQuantity}=await import('./ml-stock-target.ts');
  assert.equal(mappedMercadoLivreQuantity([
    {type:'selling_address',store:'selling_address',node:'default',quantity:84},
    {type:'fulfillment',store:'full',node:'full',quantity:12},
  ],{store:'selling_address',node:'default'}),84);
  assert.throws(()=>mappedMercadoLivreQuantity([],{store:'selling_address',node:'default'}),/invalid_quantity/);
});

test('worker accepts the Vault-backed scheduler key when a duplicate Edge secret is absent', async () => {
  const { authorizeWorker } = await import('./worker-auth.ts');
  const calls = [];
  const db = async (parts, candidate) => {
    calls.push([parts.join('?'), candidate]);
    return [{ authorized: true }];
  };
  const candidate = 'a'.repeat(64);
  assert.equal(await authorizeWorker(db, undefined, candidate), true);
  assert.equal(calls[0][1], candidate);
  assert.equal(await authorizeWorker(db, undefined, 'invalid'), false);
});

test('worker routes listing edit commands to the provider edit operation',async()=>{
  const{provider}=await import('./providers/mercado-livre.ts');const calls=[];const replies=[
    {id:'MLB1',seller_id:7,status:'active',available_quantity:1,variations:[]},{},
    {id:'MLB1',seller_id:7,status:'paused',available_quantity:1,variations:[]}];
  const api=provider({seller:'7',token:'token',stockEnabled:true,listingEnabled:true,capabilities:['listing.edit']},
    async(url,init)=>{calls.push([url,init]);return Response.json(replies.shift())});
  await api.execute({kind:'status',listingId:'MLB1',status:'paused',idempotencyKey:'status-1'});
  assert.equal(JSON.parse(calls[1][1].body).status,'paused');
});

test('initial order backfill imports every page in the requested period', async () => {
  const { importOrderRange } = await import('./index.ts');
  const queries = [], imported = [];
  const pages = [
    { items: [{ id: '1' }, { id: '2' }], cursor: '2' },
    { items: [{ id: '3' }], cursor: null },
  ];
  await importOrderRange({ orders: async query => { queries.push(query); return pages.shift(); } },
    { order: async order => imported.push(order.id) }, 1796612400000, 1796698800000);
  assert.deepEqual(imported, ['1', '2', '3']);
  assert.deepEqual(queries, [
    { timeFrom: 1796612400000, timeTo: 1796698800000, cursor: undefined },
    { timeFrom: 1796612400000, timeTo: 1796698800000, cursor: '2' },
  ]);
});

test('inbox diagnostics retain only a safe provider status', async () => {
  const { safeInboxError } = await import('./index.ts');
  assert.deepEqual(safeInboxError({ status: 400, message: 'token=secret' }),
    { code: 'provider_400', message: 'O provedor recusou a sincronização (HTTP 400).' });
  assert.deepEqual(safeInboxError({ message: 'token=secret' }),
    { code: 'provider_error', message: 'O provedor não concluiu a sincronização.' });
  assert.deepEqual(safeInboxError({ message: 'invalid_order' }),
    { code: 'invalid_order', message: 'O provedor devolveu pedidos em formato inesperado.' });
  assert.deepEqual(safeInboxError({ message: 'missing_listing_mapping' }),
    { code: 'missing_listing_mapping', message: 'A sincronização foi interrompida (missing_listing_mapping).' });
});
