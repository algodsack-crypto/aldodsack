create schema shopee_private;
revoke all on schema shopee_private from public,anon,authenticated,service_role;

create table shopee_private.oauth_states(
  state_hash text primary key check(state_hash~'^[0-9a-f]{64}$'),org uuid not null,channel text not null default 'Shopee' check(channel='Shopee'),account uuid not null,
  actor uuid not null references auth.users,expires_at timestamptz not null,consumed_at timestamptz,
  foreign key(org,channel,account) references public.marketplace_accounts(organization_id,channel,id) on delete cascade
);
create table shopee_private.accounts(
  org uuid not null,channel text not null default 'Shopee' check(channel='Shopee'),account uuid not null,shop_id bigint not null check(shop_id>0),actor uuid not null references auth.users,
  cipher text not null,expires_at timestamptz not null,refresh_lock uuid,approved boolean not null default false,warehouse uuid,
  primary key(org,account),unique(shop_id),
  foreign key(org,channel,account) references public.marketplace_accounts(organization_id,channel,id) on delete cascade,
  foreign key(org,warehouse) references public.warehouses(organization_id,id)
);
create table shopee_private.provider_cursors(
  org uuid not null,account uuid not null,kind text not null,cursor text,updated_at timestamptz not null default now(),
  primary key(org,account,kind),foreign key(org,account) references shopee_private.accounts on delete cascade
);
create table shopee_private.listing_idempotency(
  org uuid not null,account uuid not null,idempotency_key text not null,payload_hash text not null,
  external_id text,status text not null check(status in('reserved','confirmed','unknown')),
  updated_at timestamptz not null default now(),primary key(org,account,idempotency_key),
  foreign key(org,account) references shopee_private.accounts on delete cascade
);

create function shopee_private.consume_state(digest text) returns shopee_private.oauth_states
language plpgsql set search_path='' as $$ declare result shopee_private.oauth_states;begin
 update shopee_private.oauth_states set consumed_at=clock_timestamp() where state_hash=digest and consumed_at is null
   and expires_at>clock_timestamp() returning * into result;return result;end $$;
create function shopee_private.record_event(shop bigint,event_key text) returns boolean
language plpgsql set search_path='' as $$declare a shopee_private.accounts;begin
 select * into strict a from shopee_private.accounts where shop_id=shop and approved;
 return public.record_integration_event(a.org,'Shopee',a.account,event_key);end$$;
create function shopee_private.reserve_listing(org_id uuid,account_id uuid,key text,hash text)
returns text language plpgsql set search_path='' as $$declare row shopee_private.listing_idempotency;begin
 insert into shopee_private.listing_idempotency(org,account,idempotency_key,payload_hash,status)
 values(org_id,account_id,key,hash,'reserved') on conflict do nothing;
 select * into strict row from shopee_private.listing_idempotency where org=org_id and account=account_id and idempotency_key=key;
 if row.payload_hash<>hash then raise exception 'idempotency_conflict' using errcode='22023';end if;
 return row.external_id;end$$;
create function shopee_private.confirm_listing(org_id uuid,account_id uuid,key text,external_id text) returns void
language sql set search_path='' as $$update shopee_private.listing_idempotency set external_id=$4,status='confirmed',updated_at=now()
 where org=$1 and account=$2 and idempotency_key=$3$$;

revoke all on all tables in schema shopee_private from public,anon,authenticated,service_role;
revoke all on all functions in schema shopee_private from public,anon,authenticated,service_role;
grant select,insert,update,delete on all tables in schema shopee_private to service_role;
grant execute on all functions in schema shopee_private to service_role;

alter table public.order_ingestion_events drop constraint order_ingestion_events_kind_check;
alter table public.order_ingestion_events add constraint order_ingestion_events_kind_check check(kind in('order','payment','return','shipment'));
create function public.record_marketplace_shipment_event(payload jsonb) returns uuid language plpgsql security definer set search_path=''
as $$declare ordered uuid;shipment public.order_shipments;org uuid:=(payload->>'organization_id')::uuid;begin
 perform order_private.require_write(org);select id into ordered from public.orders where organization_id=org
   and channel=payload->>'channel' and external_order_id=payload->>'external_order_id' for update;
 if ordered is null then raise exception 'Pedido não encontrado' using errcode='23503';end if;
 if exists(select from public.order_ingestion_events where organization_id=org and kind='shipment' and external_event_id=payload->>'event_id')then
  select * into shipment from public.order_shipments where organization_id=org and external_shipment_id=payload->>'external_shipment_id';return shipment.id;end if;
 insert into public.order_shipments(organization_id,order_id,external_shipment_id,status,carrier,tracking_code,external_version,occurred_at)
 values(org,ordered,payload->>'external_shipment_id',(payload->>'status')::public.shipment_status,payload->>'carrier',payload->>'tracking_code',
 (payload->>'version')::bigint,(payload->>'occurred_at')::timestamptz) on conflict(organization_id,external_shipment_id)do update
 set status=excluded.status,carrier=excluded.carrier,tracking_code=excluded.tracking_code,external_version=excluded.external_version,
 occurred_at=excluded.occurred_at,updated_at=now() where public.order_shipments.external_version<excluded.external_version returning * into shipment;
 insert into public.order_ingestion_events values(org,'shipment',payload->>'event_id',ordered,(payload->>'version')::bigint,
 (payload->>'occurred_at')::timestamptz,payload->>'status',payload,true,default);return shipment.id;end$$;
revoke all on function public.record_marketplace_shipment_event(jsonb) from public,anon,authenticated;
grant execute on function public.record_marketplace_shipment_event(jsonb) to service_role;

create function shopee_private.claim_reconciliation(worker text,"limit" integer) returns setof public.sync_jobs
language plpgsql set search_path='' as $$declare job public.sync_jobs;begin
 perform public.reclaim_expired_sync_leases();
 for job in with ready as(select id from public.sync_jobs where channel='Shopee' and job_kind<>'inbox' and status='pending'
   and available_at<=clock_timestamp() order by available_at,id limit $2 for update skip locked)
 update public.sync_jobs j set status='leased',worker_id=$1,attempt=j.attempt+1,lease_expires_at=clock_timestamp()+interval '5 minutes',
 updated_at=clock_timestamp() from ready where j.id=ready.id returning j.* loop
  insert into public.sync_job_attempts(job_id,attempt,worker_id)values(job.id,job.attempt,$1);return next job;end loop;end$$;
revoke all on function shopee_private.claim_reconciliation(text,integer) from public,anon,authenticated,service_role;
grant execute on function shopee_private.claim_reconciliation(text,integer) to service_role;
