import test from 'node:test';
import assert from 'node:assert/strict';

test('discovers and persists a missing Mercado Livre stock target', async () => {
  const queries=[];
  const db=async(parts,...values)=>{
    const sql=parts.join('?');queries.push([sql,values]);
    if(sql.includes('from ml_private.stock_products'))return [];
    if(sql.includes('from ml_private.stock_exclusions'))return [];
    if(sql.includes('from ml_private.locations'))return [{store:'selling_address',node:'default'}];
    if(sql.includes('insert into ml_private.stock_products'))return [];
    throw Error('unexpected_query');
  };
  const job={organization_id:'org',account_id:'account',external_listing_id:'MLB1',external_variation_id:''};
  const {ensureMercadoLivreStockTarget}=await import('./ml-stock-target.ts');
  const target=await ensureMercadoLivreStockTarget(db,job,'MLBU9',async()=>({
    product:'MLBU9',locations:[{type:'selling_address',store:'selling_address',node:'default',quantity:4}],
  }));
  assert.deepEqual(target,{product:'MLBU9',store:'selling_address',node:'default'});
  assert.equal(queries.some(([sql])=>sql.includes('insert into ml_private.stock_products')),true);
});

test('rejects a discovered target outside the configured warehouse location', async () => {
  const db=async(parts)=>{
    const sql=parts.join('?');
    if(sql.includes('from ml_private.stock_products'))return [];
    if(sql.includes('from ml_private.stock_exclusions'))return [];
    if(sql.includes('from ml_private.locations'))return [{store:'selling_address',node:'default'}];
    throw Error('unexpected_query');
  };
  const job={organization_id:'org',account_id:'account',external_listing_id:'MLB1',external_variation_id:''};
  const {ensureMercadoLivreStockTarget}=await import('./ml-stock-target.ts');
  await assert.rejects(()=>ensureMercadoLivreStockTarget(db,job,'MLBU9',async()=>({
    product:'MLBU9',locations:[{type:'seller_warehouse',store:'other',node:'other',quantity:4}],
  })),/unmapped_location/);
});

test('persists and rejects a provider-managed Full stock target', async () => {
  const queries=[];
  const db=async(parts,...values)=>{
    const sql=parts.join('?');queries.push([sql,values]);
    if(sql.includes('from ml_private.stock_products'))return [];
    if(sql.includes('from ml_private.stock_exclusions'))return [];
    if(sql.includes('from ml_private.locations'))return [{store:'selling_address',node:'default'}];
    if(sql.includes('insert into ml_private.stock_exclusions'))return [];
    throw Error('unexpected_query');
  };
  const job={organization_id:'org',account_id:'account',external_listing_id:'MLB1',external_variation_id:''};
  const {ensureMercadoLivreStockTarget}=await import('./ml-stock-target.ts');
  await assert.rejects(()=>ensureMercadoLivreStockTarget(db,job,'MLBU9',async()=>({
    product:'MLBU9',locations:[{type:'fulfillment',store:'full',node:'full',quantity:4}],
  })),/unsupported_stock/);
  assert.equal(queries.some(([sql])=>sql.includes('insert into ml_private.stock_exclusions')),true);
});
