import type{MarketplaceProviderContract,NormalizedCatalogListing,NormalizedOrder,NormalizedReturn,NormalizedShipment}
  from'../_shared/integrations/provider-contract.ts';
interface Writer {
  order(value:NormalizedOrder):Promise<void>;
  item(value:NormalizedCatalogListing):Promise<void>;
  shipment(orderId:string,value:NormalizedShipment):Promise<void>;
  returnRecord(value:NormalizedReturn):Promise<void>;
}
export async function dispatch([topic,path]:string[],api:MarketplaceProviderContract,writer:Writer) {
  if (topic === 'orders_v2' && /^\/orders\/\d+$/.test(path)) {
    const page=await api.orders({id:path.slice(8)});if(page.items.length!==1)throw Error('invalid_order');return writer.order(page.items[0]);
  }
  if(topic==='items'&&/^\/items\/MLB\d+$/.test(path))return writer.item(await api.listing(path.slice(7)));
  if(topic==='shipments'&&/^\/shipments\/\d+$/.test(path)){const shipment=await api.shipment(path.slice(11));
    if(!shipment.orderId)throw Error('invalid_shipment');return writer.shipment(shipment.orderId,shipment)}
  if(topic==='claims'&&/^\/post-purchase\/v2\/claims\/\d+$/.test(path)){const page=await api.returns({id:path.split('/').at(-1)!});
    if(page.items.length!==1)throw Error('invalid_return');return writer.returnRecord(page.items[0])}
  throw Error('invalid_job');
}
if (import.meta.main) void import('./runtime.ts').then((runtime) => runtime.serveWorker());
