import { database, encryption, required } from '../_shared/integrations/ml-server.ts';
import { loadProviderConfiguration } from '../_shared/integrations/provider-config.ts';
import { provider } from '../marketplace-worker/providers/mercado-livre.ts';
import { rotate } from '../mercado-livre-oauth/index.ts';
import { rotationStore } from '../mercado-livre-oauth/store.ts';
import { discoverWarehouseLocations,warehouseHandler,type EligibleMapping,type WarehouseDependencies } from './runtime.ts';

function claims(token:string){
  try{return JSON.parse(atob(token.split('.')[1].replaceAll('-','+').replaceAll('_','/')))}catch{return null}
}

Deno.serve(async request=>{
  const db=database();
  try{
    let cachedApi:Promise<ReturnType<typeof provider>>|null=null;
    const apiFor=async(org:string,account:string)=>{
      if(cachedApi)return cachedApi;
      cachedApi=(async()=>{
        const configuration=await loadProviderConfiguration(db,org,'ML');
        if(!configuration?.clientId||!configuration.clientSecret)throw Error('provider_unavailable');
        let[row]=await db`select m.*,p.capabilities,p.listing_write_enabled from ml_private.accounts m
          join marketplace_accounts p on(p.organization_id,p.channel,p.id)=(m.org,'ML',m.account)
          where m.org=${org} and m.account=${account} and p.status='connected' and not m.recovery`;
        if(!row)throw Error('reauthorization_required');
        const vault=encryption(configuration.encryptionKey),settings={clientId:configuration.clientId,
          clientSecret:configuration.clientSecret,redirect:configuration.redirect};
        if(+row.expires_at<=Date.now()+60000){await rotate(settings,rotationStore(db,vault,org,row.seller),account,fetch);
          [row]=await db`select m.*,p.capabilities,p.listing_write_enabled from ml_private.accounts m
            join marketplace_accounts p on(p.organization_id,p.channel,p.id)=(m.org,'ML',m.account)
            where m.org=${org} and m.account=${account} and p.status='connected' and not m.recovery`;}
        const token=(await vault.open(row.cipher,org+'/'+account)).access_token;
        return provider({token,seller:String(row.seller),stockEnabled:row.stock_enabled===true,
          listingEnabled:row.listing_write_enabled===true,capabilities:row.capabilities},fetch);
      })();return cachedApi;
    };
    const deps:WarehouseDependencies={
      async authenticate(incoming,org,account,_action){
        const authorization=incoming.headers.get('authorization');if(!authorization?.startsWith('Bearer '))return null;
        const token=authorization.slice(7),response=await fetch(required('SUPABASE_URL')+'/auth/v1/user',{
          redirect:'error',headers:{Authorization:authorization,apikey:required('SUPABASE_ANON_KEY')}});
        if(!response.ok)return null;const{id:actor}=await response.json(),value=claims(token);
        if(!value?.session_id||value.sub!==actor)return null;
        const rows=await db`select 1 from marketplace_accounts a join organization_members m using(organization_id)
          where a.organization_id=${org} and a.channel='ML' and a.id=${account} and m.user_id=${actor}
          and exists(select from role_permissions p where p.role=m.business_role and(p.module='integrations' or p.module='*')
            and(p.action='read' or p.action='*'))
          and exists(select from role_permissions p where p.role=m.business_role and(p.module='mappings' or p.module='*')
            and(p.action='write' or p.action='*'))`;
        return rows.length?{actor:String(actor)}:null;
      },
      async warehouses(org){return(await db`select id,name from warehouses where organization_id=${org} order by name,id`)
        .map(row=>({id:String(row.id),name:String(row.name)}))},
      async mapping(org,account){const[row]=await db`select l.warehouse,w.name warehouse_name,l.store,l.node
        from ml_private.locations l join warehouses w on(w.organization_id,w.id)=(l.org,l.warehouse)
        where l.org=${org} and l.account=${account}`;if(!row)return null;
        const products=await db`select external_listing_id listing,external_variation_id variation,product
          from ml_private.stock_products where org=${org} and account=${account} order by external_listing_id,external_variation_id`;
        return{warehouse:String(row.warehouse),warehouseName:String(row.warehouse_name),store:String(row.store),node:String(row.node),
          eligibleMappings:products.map(value=>({listing:String(value.listing),variation:String(value.variation),product:String(value.product)}))}},
      async discover(org,account){
        const mappings=await db`select external_listing_id listing,external_variation_id variation from listing_mappings
          where organization_id=${org} and channel='ML' and account_id=${account} order by external_listing_id,external_variation_id`;
        const api=await apiFor(org,account);
        return discoverWarehouseLocations(mappings.map(mapping=>({listing:String(mapping.listing),variation:String(mapping.variation)})),
          (listing,variation)=>api.warehouseLocations(listing,variation));
      },
      async save(value){const eligible=value.eligibleMappings as EligibleMapping[];
        await db`select ml_private.save_stock_location(${value.org},${value.account},${value.warehouse},${value.store},${value.node},${db.json(eligible)})`},
    };
    return await warehouseHandler(request,deps);
  }finally{await db.end()}
});
