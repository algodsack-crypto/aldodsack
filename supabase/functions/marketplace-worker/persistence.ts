import type{NormalizedCatalogListing,NormalizedOrder,NormalizedReturn,NormalizedShipment,ReturnStatus}
  from '../_shared/integrations/provider-contract.ts';
import type postgres from 'npm:postgres@3.4.7';
type Sql = postgres.TransactionSql;
export type Scope={org:string;account:string;actor:string;warehouse:string|null;channel:'ML'|'Shopee';providerLabel:string};

export async function dispatchInventoryOutbox(db:postgres.Sql,worker:string){
  await db`select * from public.dispatch_inventory_outbox(${worker},50)`;
}
export async function claimReconciliationJob(db:postgres.Sql,worker:string){
  const [job]=await db`select * from public.claim_sync_reconciliation_jobs(${worker},1)`;
  return job;
}
export async function startReconciliationJob(db:postgres.Sql,job:string,attempt:number,worker:string){
  const [result]=await db`select public.start_sync_reconciliation_job(${job},${attempt},${worker}) ok`;
  return result?.ok===true;
}
export async function finishReconciliationJob(db:postgres.Sql,job:string,attempt:number,worker:string,
  result:{outcome:string;code?:string;message?:string;retryAfterSeconds?:number;providerVersion?:string;observedQuantity?:number}){
  const [finished]=await db`select public.finish_sync_reconciliation_job(${job},${attempt},${worker},${result.outcome},
    ${result.code??null},${result.message??null},${result.retryAfterSeconds??null},${result.providerVersion??null},
    ${result.observedQuantity??null}) ok`;
  return finished?.ok===true;
}
export async function guardSyncStockWrite(db:postgres.Sql,job:string,attempt:number,worker:string,
  phase:'before'|'after',writtenVersion?:number){
  const [result]=await db`select sync_private.guard_sync_stock_write(${job},${attempt},${worker},${phase},
    ${writtenVersion??null}) guard`;
  return result.guard as {allowed:boolean;sourceVersion:number;desiredQuantity:number};
}

export function imports(sql: Sql, a: Scope) {
  async function fresh(kind: string, id: string, updated: string, payload: postgres.JSONValue) {
    const [row] = await sql`select ml_private.new_snapshot(${a.org},${a.account},${kind},${id},${updated},${
      sql.json(payload)
    }) fresh`;
    return row.fresh;
  }
  async function review(kind:'order'|'shipment'|'return',externalId:string,providerStatus:string|null,occurredAt:string,payload:unknown,
    reviewReason?:string){
    const safePayload=JSON.parse(JSON.stringify(payload)) as postgres.JSONValue;
    await sql`select set_config('request.jwt.claim.sub',${a.actor},true)`;
    await sql`select record_marketplace_review(${sql.json({organization_id:a.org,channel:a.channel,account_id:a.account,
      kind,external_id:externalId,provider_status:providerStatus?.trim()?providerStatus:reviewReason??'status_unknown',
      occurred_at:occurredAt,payload:safePayload})})`;
  }
  return {
    async item(item:NormalizedCatalogListing) {
      if(!item.updatedAt)throw Error('invalid_listing');const variants=(item.variations??[]).map(v=>({id:v.id,
        product:v.providerProductId??null,sku:v.sku}));
      if (
        !await fresh('item',item.id,item.updatedAt,{
          variants,
          product:item.providerProductId??null,sku:item.merchantSku??null,tags:item.tags??[],
        })
      ) return;
      await sql`insert into listings values(${a.org},${a.channel},${a.account},${item.id},${item.title??item.id},${(item.priceMinor??0)/100},${item.status})
        on conflict on constraint listings_pkey do update set title=excluded.title,price=excluded.price,status=excluded.status`;
      for (const variant of variants.length ? variants : [{ id: '' }]) {
        await sql`insert into listing_variations values(${a.org},${a.channel},${a.account},${item.id},${variant.id}) on conflict do nothing`;
      }
    },
    async order(order:NormalizedOrder) {
      const updated=order.updatedAt;if(!updated)throw Error('invalid_order');
      if (!await fresh('order', order.id, updated, order)) return;
      if(order.status==='review_required'||order.reviewRequired){
        await review('order',order.id,order.providerStatus??order.status,updated,order);return}
      if (!a.warehouse) throw Error('unmapped_warehouse');
      const[stored]=await sql`select id,status::text status from orders where organization_id=${a.org} and channel=${a.channel}
        and external_order_id=${order.id}`;
      const lines = new Map<string,{quantity:number;unitPriceMinor:number;sku:string}>();
      for (const line of order.lines) {
        if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) throw Error('invalid_order');
        const [historical]=stored?await sql`select variation_id from order_items where organization_id=${a.org}
          and order_id=${stored.id} and sku_snapshot=${line.listingId}`:[];
        const [mapped] = historical?[historical]:
          await sql`select variation_id from listing_mappings where organization_id=${a.org} and channel=${a.channel}
          and account_id=${a.account} and external_listing_id=${line.listingId} and external_variation_id=${line.variationId}`;
        if (!mapped) {
          await review('order',order.id,'unmapped_line',updated,{...order,reviewReason:'unmapped_line'});
          return;
        }
        const prior=lines.get(mapped.variation_id);lines.set(mapped.variation_id,{quantity:(prior?.quantity??0)+line.quantity,
          unitPriceMinor:prior?.unitPriceMinor??line.unitPriceMinor??0,sku:prior?.sku??line.listingId});
      }
      const items=Array.from(lines,([variation_id,line])=>({variation_id,warehouse_id:a.warehouse,quantity:line.quantity,
        sku:line.sku,title:line.sku,unit_price_minor:line.unitPriceMinor,discount_minor:0,fee_minor:0,freight_minor:0,tax_minor:0,
        total_minor:line.unitPriceMinor*line.quantity}));
      const canonical=order.status==='processing'?'confirmed':order.status;
      if(!stored)for(const item of items){
        const[balance]=await sql`select available from stock_balances where organization_id=${a.org}
          and variation_id=${item.variation_id} and warehouse_id=${item.warehouse_id} for update`;
        if(Number(balance?.available??0)<item.quantity){
          await review('order',order.id,'insufficient_stock',updated,{...order,reviewReason:'insufficient_stock'});
          return;
        }
      }
      await sql`select set_config('request.jwt.claim.sub',${a.actor},true)`;
      const progression=['pending','confirmed','paid','shipped','delivered'];
      let path:string[];if(canonical==='cancelled')path=stored?[canonical]:['pending',canonical];else{const target=progression.indexOf(canonical);
        const current=stored?progression.indexOf(String(stored.status)):-1;if(target<0||stored&&current<0||current>target){
          await review('order',order.id,order.providerStatus??order.status,updated,order);return}
        path=current===target?[canonical]:progression.slice(current+1,target+1)}
      const subtotal=items.reduce((sum,item)=>sum+item.total_minor,0);let orderVersion=Math.max(1,Date.parse(updated))*100;
      let financialSnapshot:Record<string,unknown>={organization_id:a.org,
        event_id:`${a.channel}:${order.id}:${canonical}:financial-v2:${updated}`,version:orderVersion,occurred_at:updated,channel:a.channel,
        external_order_id:order.id,status:canonical,currency:order.currency,marketplace_account_id:a.account,
        totals:{subtotal_minor:subtotal,discount_minor:0,fee_minor:0,freight_minor:0,tax_minor:0,total_minor:subtotal},items};
      await sql`select order_private.refresh_order_financial_lines(${sql.json(financialSnapshot as postgres.JSONValue)})`;
      for(const status of path){financialSnapshot={organization_id:a.org,
        event_id:`${a.channel}:${order.id}:${status}:financial-v2:${updated}`,version:++orderVersion,occurred_at:updated,channel:a.channel,
        external_order_id:order.id,status,currency:order.currency,marketplace_account_id:a.account,
        totals:{subtotal_minor:subtotal,discount_minor:0,fee_minor:0,freight_minor:0,tax_minor:0,total_minor:subtotal},items};
        await sql`select ingest_order_snapshot(${sql.json(financialSnapshot as postgres.JSONValue)})`}
      let version=Math.max(1,Date.parse(updated))*1000;
      for(const payment of [...order.payments].sort((left,right)=>String(left.occurredAt).localeCompare(String(right.occurredAt)))){
        const base={organization_id:a.org,channel:a.channel,external_order_id:order.id,provider:a.providerLabel,
          external_payment_id:payment.id,amount_minor:payment.amountMinor,currency:payment.currency,
          occurred_at:payment.occurredAt??updated};
        const paymentPath=payment.status==='captured'||payment.status==='refunded'?['pending','authorized','captured']:
          payment.status==='authorized'?['pending','authorized']:['pending',payment.status].filter((status,index,self)=>self.indexOf(status)===index);
        for(const status of paymentPath)await sql`select record_payment_event(${sql.json({...base,
          event_id:`${a.channel}:${payment.id}:${status}:financial-v2:${updated}`,version:++version,status})})`;
      }
      const refunded=new Map<string,number>();for(const refund of [...order.refunds].sort((left,right)=>String(left.occurredAt).localeCompare(String(right.occurredAt)))){
        const payment=order.payments.find(item=>item.id===refund.paymentId);if(!payment)throw Error('invalid_refund');
        const[refundState]=await sql`select p.refunded_minor,exists(select 1 from order_refunds r where r.organization_id=p.organization_id
          and r.payment_id=p.id and r.external_refund_id=${refund.id}) refund_exists from order_payments p where
          p.organization_id=${a.org} and p.provider=${a.providerLabel} and p.external_payment_id=${payment.id}`;
        if(refundState?.refund_exists)continue;
        const alreadyRefunded=refunded.get(payment.id)??Number(refundState?.refunded_minor??0);
        const totalRefunded=alreadyRefunded+refund.amountMinor;
        if(!Number.isSafeInteger(refund.amountMinor)||refund.amountMinor<1||totalRefunded>payment.amountMinor){
          await review('order',order.id,'invalid_refund',refund.occurredAt??updated,{...order,reviewReason:'invalid_refund',refund});
          continue;
        }
        refunded.set(payment.id,totalRefunded);
        await sql`select record_payment_event(${sql.json({organization_id:a.org,channel:a.channel,external_order_id:order.id,
          provider:a.providerLabel,external_payment_id:payment.id,event_id:`${a.channel}:${refund.id}:financial-v2:${updated}`,version:++version,
          occurred_at:refund.occurredAt??updated,status:totalRefunded>=payment.amountMinor?'refunded':'partially_refunded',
          amount_minor:payment.amountMinor,currency:payment.currency,refund:{external_refund_id:refund.id,amount_minor:refund.amountMinor}})})`}
    },
    async shipment(orderId:string,shipment:NormalizedShipment){const occurred=shipment.updatedAt??new Date().toISOString();
      if(shipment.reviewRequired||shipment.status===null){await review('shipment',shipment.id,shipment.providerStatus,occurred,shipment,
        shipment.reviewReason);return}
      await sql`select set_config('request.jwt.claim.sub',${a.actor},true)`;
      await sql`select record_marketplace_shipment_event(${sql.json({organization_id:a.org,channel:a.channel,external_order_id:orderId,
        external_shipment_id:shipment.id,event_id:`${a.channel}:${shipment.id}:${occurred}`,version:Math.max(1,Date.parse(occurred)),
        occurred_at:occurred,status:shipment.status,carrier:shipment.carrier,tracking_code:shipment.tracking})})`},
    async returnRecord(value:NormalizedReturn){const occurred=value.updatedAt??value.createdAt??new Date().toISOString();
      if(value.reviewRequired||value.status===null){await review('return',value.id,value.providerStatus,occurred,value,value.reviewReason);return}
      await sql`select set_config('request.jwt.claim.sub',${a.actor},true)`;
      const items=[];for(const line of value.lines){const [mapped]=await sql`select variation_id from listing_mappings where organization_id=${a.org}
        and channel=${a.channel} and account_id=${a.account} and external_listing_id=${line.listingId} and external_variation_id=${line.variationId}`;
        if(!mapped||!a.warehouse)throw Error('unmapped_line');items.push({variation_id:mapped.variation_id,warehouse_id:a.warehouse,
          quantity:line.quantity,reason:value.reason})}
      const path:ReturnStatus[]=value.status==='rejected'?['requested','authorized','in_transit','received','inspected','rejected']:
        value.status==='accepted'?['requested','authorized','in_transit','received','inspected','accepted']:
        ['requested','authorized','in_transit','received','inspected'].slice(0,Math.max(1,
          ['requested','authorized','in_transit','received','inspected'].indexOf(value.status)+1)) as ReturnStatus[];
      let version=Math.max(1,Date.parse(occurred))*10;for(const status of path)await sql`select record_return_event(${sql.json({organization_id:a.org,
        channel:a.channel,external_order_id:value.orderId,external_return_id:value.id,event_id:`${a.channel}:${value.id}:${status}`,
        version:++version,occurred_at:occurred,status,items})})`},
  };
}
