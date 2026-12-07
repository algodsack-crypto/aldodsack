type StockJob={organization_id:string;account_id:string;external_listing_id:string;external_variation_id:string};
type Row={product:string;store:string;node:string};
type Sql=(parts:TemplateStringsArray,...values:unknown[])=>Promise<Row[]>;
type StockLocation={store:string;node:string;quantity:number};

export async function resolveMercadoLivreStockTarget(db:Sql,job:StockJob){
  const[row]=await db`select product,store,node from ml_private.stock_products
    where org=${job.organization_id} and account=${job.account_id}
      and external_listing_id=${job.external_listing_id} and external_variation_id=${job.external_variation_id}`;
  if(!row||!/^MLBU\d+$/.test(String(row.product))||!String(row.store)||!String(row.node))throw Error('unmapped_location');
  return{product:String(row.product),store:String(row.store),node:String(row.node),
    ...(job.external_variation_id?{variation:job.external_variation_id}:{})};
}

export function mappedMercadoLivreQuantity(locations:StockLocation[],target:{store?:string;node?:string}){
  const quantity=Number(locations.find(location=>location.store===target.store&&location.node===target.node)?.quantity);
  if(!Number.isSafeInteger(quantity)||quantity<0)throw Error('invalid_quantity');
  return quantity;
}
