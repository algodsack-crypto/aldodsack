-- A paid sale found by fiscal discovery can predate the operational webhook.
-- Queue a normal order read, never manufacture a payment or an inventory adjustment.
create or replace function ml_private.retry_pending_orders()
returns integer language plpgsql set search_path='' as $$
declare queued integer;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('ml_private.retry_pending_orders',0)) then
    return 0;
  end if;
  with busy as materialized (
    select i.organization_id,i.account_id,substring(i.event_key from '/orders/([0-9]+)"') as id
    from public.webhook_inbox i join public.sync_jobs j on j.event_id=i.id
    where i.channel='ML' and i.event_key like '["orders_v2",%'
      and (j.status in ('queued','running') or i.received_at>now()-interval '5 minutes'
        or (j.status='failed' and j.updated_at>now()-interval '1 hour'))
  ), candidates as materialized (
    select s.org,s.account,s.id,m.warehouse,a.dispatch_at,operational.payload->'lines' as lines
    from ml_private.fiscal_snapshot_agenda a
    join ml_private.fiscal_sales s on (s.org,s.account,s.id)=(a.org,a.account,a.external_order_id)
    join ml_private.accounts m on (m.org,m.account)=(s.org,s.account)
    join public.marketplace_accounts p on (p.organization_id,p.channel,p.id)=(s.org,'ML',s.account)
    left join ml_private.snapshots operational on
      (operational.org,operational.account,operational.kind,operational.id)=(s.org,s.account,'order',s.id)
    where p.status='connected' and not m.recovery and m.warehouse is not null
      and s.id ~ '^[1-9][0-9]*$' and s.payload->>'status'='paid'
      and a.shipment_id ~ '^[1-9][0-9]*$' and nullif(a.logistic_type,'') is not null
      and (s.payload->>'shipmentId' is null or s.payload->>'shipmentId'=a.shipment_id)
      and ml_private.pending_dispatch(a.dispatch_at,s.updated,a.shipment_status,
        a.shipment_substatus,a.logistic_type,a.remote_order_status)
      and not exists (select from public.orders o where
        (o.organization_id,o.channel,o.external_order_id)=(s.org,'ML',s.id))
      and not exists (select from busy b where (b.organization_id,b.account_id,b.id)=(s.org,s.account,s.id))
      and not exists (select from public.marketplace_reviews r
        where (r.organization_id,r.channel,r.account_id,r.kind,r.external_id)=(s.org,'ML',s.account,'order',s.id)
          and r.status='open' and r.provider_status not in ('insufficient_stock','unmapped_line'))
  ), ready as (
    select c.* from candidates c
    -- Unknown order lines need a provider read. For known lines wait for the mapping
    -- and enough available units in this account's warehouse, including repeated SKUs.
    where not exists (
      select from jsonb_array_elements(case when jsonb_typeof(c.lines)='array' then c.lines else '[]'::jsonb end) l
      left join public.listing_mappings m on
        (m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id)=
        (c.org,'ML',c.account,coalesce(l->>'listingId',l->>'listing'),coalesce(l->>'variationId',l->>'variation',''))
      left join public.stock_balances b on
        (b.organization_id,b.variation_id,b.warehouse_id)=(c.org,m.variation_id,c.warehouse)
      group by m.variation_id,b.available
      having m.variation_id is null or bool_or(coalesce(l->>'quantity','') !~ '^[1-9][0-9]{0,9}$')
        or coalesce(b.available,0) < sum(case when l->>'quantity' ~ '^[1-9][0-9]{0,9}$' then (l->>'quantity')::bigint end)
    )
    order by c.dispatch_at,c.org,c.account,c.id limit 10
  )
  select count(*) filter (where public.record_integration_event(org,'ML',account,
    jsonb_build_array('orders_v2','/orders/'||id,'fiscal-retry',floor(extract(epoch from now())/300)::bigint)::text))
    into queued from ready;
  return queued;
end $$;
revoke all on function ml_private.retry_pending_orders() from public,anon,authenticated,service_role;

-- The worker locks the account and reads the order live before calling new_snapshot.
-- An identical version can be retried only for a missing paid order blocked by local data.
create or replace function ml_private.new_snapshot(org uuid,account uuid,kind text,id text,updated timestamptz,payload jsonb)
returns boolean language sql set search_path='' as $$
  with applied as (
    insert into ml_private.snapshots values($1,$2,$3,$4,$5,$6)
    on conflict on constraint snapshots_pkey do update set updated=excluded.updated,payload=excluded.payload
    where ml_private.snapshots.updated<excluded.updated
      or (ml_private.snapshots.updated=excluded.updated and (
        ml_private.snapshots.payload is distinct from excluded.payload
        or ($3='order' and $6->>'status'='paid'
          and not exists(select from public.orders o where
            (o.organization_id,o.channel,o.external_order_id)=($1,'ML',$4))
          and exists(select from public.marketplace_reviews r where
            (r.organization_id,r.channel,r.account_id,r.kind,r.external_id)=($1,'ML',$2,'order',$4)
            and r.status='open' and r.provider_status in ('insufficient_stock','unmapped_line'))
          and not exists(select from ml_private.snapshots f where
            (f.org,f.account,f.kind,f.id)=($1,$2,'fiscal_order',$4)
            and (f.updated>$5 or (f.updated=$5 and f.payload->>'status'='cancelled')))
        )
      ))
    returning 1
  ) select exists(select from applied)
$$;

-- Keep the dispatch deadline across the snapshot -> ERP id change. Only carry
-- over the same shipment, never an older shipment or a cancellation.
create or replace function ml_private.on_paid_order_integrated()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and old.status='paid' then return new; end if;
  update public.marketplace_reviews r set status='resolved'
    where (r.organization_id,r.channel,r.account_id,r.kind,r.external_id)=
      (new.organization_id,'ML',new.marketplace_account_id,'order',new.external_order_id)
      and r.status='open' and r.provider_status in ('insufficient_stock','unmapped_line');
  insert into ml_private.fiscal_agenda(org,order_id,shipment_id,dispatch_at,label_available_at,
    shipment_status,shipment_substatus,checked_at,sla_checked_at,logistic_type,remote_order_status)
  select a.org,new.id,a.shipment_id,a.dispatch_at,a.label_available_at,a.shipment_status,
    a.shipment_substatus,a.checked_at,a.sla_checked_at,a.logistic_type,a.remote_order_status
  from ml_private.fiscal_snapshot_agenda a join ml_private.snapshots s
    on (s.org,s.account,s.kind,s.id)=(a.org,a.account,'order',a.external_order_id)
  where (a.org,a.account,a.external_order_id)=(new.organization_id,new.marketplace_account_id,new.external_order_id)
    and a.shipment_id=s.payload->>'shipmentId' and s.payload->>'status'='paid'
    and ml_private.pending_dispatch(a.dispatch_at,s.updated,a.shipment_status,
      a.shipment_substatus,a.logistic_type,a.remote_order_status)
  on conflict do nothing;
  return new;
end $$;
revoke all on function ml_private.on_paid_order_integrated() from public,anon,authenticated,service_role;
create or replace trigger ml_paid_order_integrated after insert or update of status on public.orders
for each row when (new.channel='ML' and new.status='paid' and new.marketplace_account_id is not null)
execute function ml_private.on_paid_order_integrated();

-- The existing scheduler drains the inbox. Keep this bounded producer independent
-- so a failed reconciliation cannot block normal webhook processing.
do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    execute 'select cron.schedule($1,$2,$3)' using 'algod-pending-ml-orders','*/5 * * * *',
      'select ml_private.retry_pending_orders()';
  end if;
end $$;
