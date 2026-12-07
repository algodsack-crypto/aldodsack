import { json, preflight } from '../_shared/integrations/helpers.ts';

export type WarehouseLocation={type:string;store:string;node:string;quantity:number};
export type WarehouseDiscovery={listing:string;variation:string;product:string;locations:WarehouseLocation[]};
export type EligibleMapping={listing:string;variation:string;product:string};
export type WarehouseIdentity={actor:string};
export type WarehouseRecord={id:string;name:string};
export type SavedMapping={warehouse:string;warehouseName:string;store:string;node:string;
  eligibleMappings?:EligibleMapping[]}|null;
export type WarehouseDependencies={
  authenticate(request:Request,org:string,account:string,action:'status'|'save'):Promise<WarehouseIdentity|null>;
  warehouses(org:string):Promise<WarehouseRecord[]>;
  mapping(org:string,account:string):Promise<SavedMapping>;
  discover(org:string,account:string):Promise<WarehouseDiscovery[]>;
  save(value:{org:string;account:string;warehouse:string;store:string;node:string;
    eligibleMappings:EligibleMapping[]}):Promise<void>;
};

function aggregate(discoveries:WarehouseDiscovery[]){
  const locations=new Map<string,WarehouseLocation&{writable:boolean}>();
  for(const discovery of discoveries)for(const location of discovery.locations){
    const key=[location.type,location.store,location.node].join('\0');
    if(!locations.has(key))locations.set(key,{...location,
      writable:location.type==='seller_warehouse'||location.type==='selling_address'});
  }
  return [...locations.values()];
}
function eligible(discoveries:WarehouseDiscovery[],store:string,node:string){
  return discoveries.filter(discovery=>discovery.locations.some(location=>
    (location.type==='seller_warehouse'||location.type==='selling_address')&&
    location.store===store&&location.node===node)).map(({listing,variation,product})=>({listing,variation,product}));
}
function sameEligibility(left:EligibleMapping[]|undefined,right:EligibleMapping[]){
  const key=(value:EligibleMapping)=>[value.listing,value.variation,value.product].join('\0');
  return (left??[]).map(key).sort().join('\n')===right.map(key).sort().join('\n');
}
export async function discoverWarehouseLocations(mappings:Array<{listing:string;variation:string}>,
  read:(listing:string,variation?:string)=>Promise<{product:string;locations:WarehouseLocation[]}>) {
  const result:WarehouseDiscovery[]=[];
  for(const mapping of mappings)try{result.push({listing:mapping.listing,variation:mapping.variation,
    ...await read(mapping.listing,mapping.variation||undefined)})}catch(error){
    if((error as Error).message!=='unsupported_stock')throw error;
  }
  return result;
}

export async function warehouseHandler(request:Request,deps:WarehouseDependencies){
  const options=preflight(request);if(options)return options;
  if(request.method!=='POST')return json({},405);
  try{
    const body=await request.json() as Record<string,unknown>,org=String(body.org??''),account=String(body.account??''),
      action=body.action==='save'?'save':body.action==='status'?'status':null;
    if(!action||!org||!account)return json({},400);
    if(!await deps.authenticate(request,org,account,action))return json({},403);
    const [warehouses,current,discoveries]=await Promise.all([
      deps.warehouses(org),deps.mapping(org,account),deps.discover(org,account),
    ]);
    const locations=aggregate(discoveries),writable=locations.filter(location=>location.writable);
    const principal=warehouses.find(warehouse=>warehouse.name.trim().toLocaleLowerCase('pt-BR')==='principal')??null;
    const response=(mode:string,mapping:SavedMapping)=>json({warehouse:principal,locations,mapping,mode});
    if(action==='status'){
      if(current&&writable.some(location=>location.store===current.store&&location.node===current.node)){
        const eligibleMappings=eligible(discoveries,current.store,current.node);
        if(!sameEligibility(current.eligibleMappings,eligibleMappings))
          await deps.save({org,account,warehouse:current.warehouse,store:current.store,node:current.node,eligibleMappings});
        return response('mapped',current);
      }
      if(writable.length===0)return response('no_writable_location',null);
      if(writable.length>1)return response('selection_required',null);
      if(!principal)return json({error:'principal_warehouse_missing'},409);
      const location=writable[0],eligibleMappings=eligible(discoveries,location.store,location.node);
      await deps.save({org,account,warehouse:principal.id,store:location.store,node:location.node,eligibleMappings});
      return response('auto_mapped',{warehouse:principal.id,warehouseName:principal.name,store:location.store,node:location.node});
    }
    const warehouse=String(body.warehouse??''),store=String(body.store??''),node=String(body.node??''),
      selected=writable.find(location=>location.store===store&&location.node===node),
      erp=warehouses.find(value=>value.id===warehouse);
    if(!selected||!erp)return json({error:selected?'invalid_warehouse':'invalid_location'},400);
    const eligibleMappings=eligible(discoveries,store,node);
    await deps.save({org,account,warehouse,store,node,eligibleMappings});
    return response('mapped',{warehouse,warehouseName:erp.name,store,node});
  }catch{return json({error:'warehouse_mapping_unavailable'},503)}
}
