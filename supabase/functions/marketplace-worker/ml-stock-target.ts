type StockJob={organization_id:string;account_id:string;external_listing_id:string;external_variation_id:string};
type Row={product?:string;store:string;node:string};
type Sql=(parts:TemplateStringsArray,...values:unknown[])=>Promise<Row[]>;
type StockLocation={type?:string;store:string;node:string;quantity:number};
type StockDiscovery={product:string;locations:StockLocation[]};

export async function resolveMercadoLivreStockTarget(db:Sql,job:StockJob){
  const[row]=await db`select product,store,node from ml_private.stock_products
    where org=${job.organization_id} and account=${job.account_id}
      and external_listing_id=${job.external_listing_id} and external_variation_id=${job.external_variation_id}`;
  if(!row||!/^MLBU\d+$/.test(String(row.product))||!String(row.store)||!String(row.node))throw Error('unmapped_location');
  return{product:String(row.product),store:String(row.store),node:String(row.node),
    ...(job.external_variation_id?{variation:job.external_variation_id}:{})};
}

export async function ensureMercadoLivreStockTarget(db:Sql,job:StockJob,expectedProduct:string,
  discover:()=>Promise<StockDiscovery>){
  try{
    const existing=await resolveMercadoLivreStockTarget(db,job);
    if(existing.product!==expectedProduct)throw Error('invalid_location');
    return existing;
  }catch(error){
    if((error as Error).message!=='unmapped_location')throw error;
  }
  const[excluded]=await db`select reason from ml_private.stock_exclusions
    where org=${job.organization_id} and account=${job.account_id}
      and external_listing_id=${job.external_listing_id} and external_variation_id=${job.external_variation_id}`;
  if(excluded)throw Error('unsupported_stock');
  const[configured]=await db`select store,node from ml_private.locations
    where org=${job.organization_id} and account=${job.account_id}`;
  if(!configured)throw Error('unmapped_location');
  const discovery=await discover();
  if(discovery.product!==expectedProduct||!/^MLBU\d+$/.test(discovery.product))throw Error('invalid_location');
  const location=discovery.locations.find(value=>value.store===configured.store&&value.node===configured.node&&
    (value.type==null||value.type==='seller_warehouse'||value.type==='selling_address'));
  if(!location){
    if(discovery.locations.length>0&&discovery.locations.every(value=>value.type==='fulfillment')){
      await db`insert into ml_private.stock_exclusions(org,account,external_listing_id,external_variation_id,reason)
        values(${job.organization_id},${job.account_id},${job.external_listing_id},${job.external_variation_id},
          'unsupported_stock')
        on conflict(org,account,external_listing_id,external_variation_id)do update set
          reason=excluded.reason,updated_at=clock_timestamp()`;
      throw Error('unsupported_stock');
    }
    throw Error('unmapped_location');
  }
  await db`insert into ml_private.stock_products(org,account,external_listing_id,external_variation_id,product,store,node)
    values(${job.organization_id},${job.account_id},${job.external_listing_id},${job.external_variation_id},
      ${discovery.product},${configured.store},${configured.node})
    on conflict(org,account,external_listing_id,external_variation_id)do update set
      product=excluded.product,store=excluded.store,node=excluded.node`;
  return{product:discovery.product,store:configured.store,node:configured.node,
    ...(job.external_variation_id?{variation:job.external_variation_id}:{})};
}

export function mappedMercadoLivreQuantity(locations:StockLocation[],target:{store?:string;node?:string}){
  const quantity=Number(locations.find(location=>location.store===target.store&&location.node===target.node)?.quantity);
  if(!Number.isSafeInteger(quantity)||quantity<0)throw Error('invalid_quantity');
  return quantity;
}
