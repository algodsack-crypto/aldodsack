import test from 'node:test';
import assert from 'node:assert/strict';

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
