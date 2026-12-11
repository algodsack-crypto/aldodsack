-- Canonical production migration version.
-- Restore scheduling for every linked Mercado Livre listing and let the worker
-- discover/persist MLBU stock targets on first use.

CREATE OR REPLACE FUNCTION public.dispatch_inventory_outbox(worker_id text, "limit" integer DEFAULT 100)
 RETURNS SETOF inventory_outbox
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare source public.inventory_outbox;
begin
  if nullif(btrim(worker_id),'') is null or $2 not between 1 and 100 then
    raise exception 'Parâmetros de processamento inválidos' using errcode='22023';
  end if;
  for source in
    with ready as(
      select o.version from public.inventory_outbox o
      where o.dispatch_status='pending' or(o.dispatch_status='leased' and o.dispatch_lease_expires_at<=clock_timestamp())
      order by o.version limit $2 for update skip locked
    )update public.inventory_outbox o set dispatch_status='leased',dispatch_worker=$1,
      dispatch_lease_expires_at=clock_timestamp()+interval '2 minutes',dispatch_attempt=o.dispatch_attempt+1
      from ready where o.version=ready.version returning o.*
  loop
    insert into public.sync_jobs(organization_id,job_kind,channel,account_id,external_listing_id,
      external_variation_id,variation_id,source_outbox_version,source_version,desired_quantity,payload,
      idempotency_key,status,available_at)
    select m.organization_id,'stock_write',m.channel,m.account_id,m.external_listing_id,
      m.external_variation_id,m.variation_id,source.version,source.version,
      case when m.channel='ML' then coalesce(mapped.available,0) else coalesce(central.available,0) end,
      jsonb_build_object('source_created_at',source.created_at,'schema_version',source.schema_version)
        ||case when product.product is null then '{}'::jsonb else jsonb_build_object('product',product.product)end,
      concat('stock:',source.version,':',m.channel,':',m.account_id,':',m.external_listing_id,':',m.external_variation_id),
      'pending',clock_timestamp()
    from public.listing_mappings m join public.marketplace_accounts a
      on(a.organization_id,a.channel,a.id)=(m.organization_id,m.channel,m.account_id)
    left join ml_private.locations location on(location.org,location.account)=(m.organization_id,m.account_id)
    left join ml_private.stock_products product on(product.org,product.channel,product.account,
      product.external_listing_id,product.external_variation_id)=(m.organization_id,m.channel,m.account_id,
      m.external_listing_id,m.external_variation_id)
    left join public.stock_balances mapped on(mapped.organization_id,mapped.variation_id,mapped.warehouse_id)=
      (m.organization_id,m.variation_id,location.warehouse)
    left join lateral(select sum(balance.available)::integer available from public.stock_balances balance
      where(balance.organization_id,balance.variation_id)=(m.organization_id,m.variation_id))central on true
    where m.organization_id=source.organization_id and m.variation_id=(source.payload->>'variation_id')::uuid
      and a.status='connected' and a.capabilities?'stock.write'
    on conflict(idempotency_key) where idempotency_key is not null do nothing;
    update public.inventory_outbox set dispatch_status='dispatched',dispatch_worker=null,
      dispatch_lease_expires_at=null,dispatched_at=clock_timestamp()
      where version=source.version and dispatch_worker=$1;
    return next source;
  end loop;
end
$function$;

CREATE OR REPLACE FUNCTION public.schedule_sync_reconciliation("limit" integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare state sync_private.schedule_cursor;candidate record;processed integer:=0;inserted integer:=0;
begin
  if $1 not between 1 and 1000 then raise exception 'Limite inválido' using errcode='22023';end if;
  select * into state from sync_private.schedule_cursor where singleton for update;
  for candidate in
    select m.*,o.version,o.created_at source_created_at,product.product,
      case when m.channel='ML' then coalesce(mapped.available,0) else coalesce(central.available,0) end quantity
    from public.listing_mappings m join public.marketplace_accounts a
      on(a.organization_id,a.channel,a.id)=(m.organization_id,m.channel,m.account_id)
    join lateral(select io.version,io.created_at from public.inventory_outbox io where io.organization_id=m.organization_id
      and(io.payload->>'variation_id')::uuid=m.variation_id order by io.version desc limit 1)o on true
    left join ml_private.locations location on(location.org,location.account)=(m.organization_id,m.account_id)
    left join ml_private.stock_products product on(product.org,product.channel,product.account,
      product.external_listing_id,product.external_variation_id)=(m.organization_id,m.channel,m.account_id,
      m.external_listing_id,m.external_variation_id)
    left join public.stock_balances mapped on(mapped.organization_id,mapped.variation_id,mapped.warehouse_id)=
      (m.organization_id,m.variation_id,location.warehouse)
    left join lateral(select sum(balance.available)::integer available from public.stock_balances balance
      where(balance.organization_id,balance.variation_id)=(m.organization_id,m.variation_id))central on true
    where a.status='connected' and a.capabilities?&array['stock.read','stock.write']
      and(state.organization_id is null or row(m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id)>
        row(state.organization_id,state.channel,state.account_id,state.external_listing_id,state.external_variation_id))
    order by m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id limit $1
  loop
    processed:=processed+1;
    insert into public.sync_jobs(organization_id,job_kind,channel,account_id,external_listing_id,
      external_variation_id,variation_id,source_outbox_version,source_version,desired_quantity,payload,idempotency_key,status)
    values(candidate.organization_id,'reconcile',candidate.channel,candidate.account_id,candidate.external_listing_id,
      candidate.external_variation_id,candidate.variation_id,candidate.version,candidate.version,candidate.quantity,
      jsonb_build_object('source_created_at',candidate.source_created_at)
        ||case when candidate.product is null then '{}'::jsonb else jsonb_build_object('product',candidate.product)end,
      concat('reconcile:',date_trunc('hour',clock_timestamp()),':',candidate.channel,':',candidate.account_id,':',
        candidate.external_listing_id,':',candidate.external_variation_id),'pending')
    on conflict(idempotency_key) where idempotency_key is not null do nothing;
    if found then inserted:=inserted+1;end if;
    update sync_private.schedule_cursor set organization_id=candidate.organization_id,channel=candidate.channel,
      account_id=candidate.account_id,external_listing_id=candidate.external_listing_id,
      external_variation_id=candidate.external_variation_id where singleton;
  end loop;
  if processed<$1 then update sync_private.schedule_cursor set organization_id=null,channel=null,account_id=null,
    external_listing_id=null,external_variation_id=null where singleton;end if;
  return inserted;
end
$function$;

