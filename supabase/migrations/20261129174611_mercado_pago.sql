alter table public.marketplace_accounts drop constraint marketplace_accounts_channel_check;
alter table public.marketplace_accounts add constraint marketplace_accounts_channel_check
  check(channel in('ML','Shopee','MP'));
alter table public.marketplace_accounts add column payment_read_enabled boolean not null default false;
alter table public.marketplace_accounts add column refund_read_enabled boolean not null default false;

create or replace function public.create_marketplace_account(org uuid,provider text,account_name text)
returns uuid language plpgsql security definer set search_path='' as $$
declare account uuid;
begin
  if provider not in('ML','Shopee','MP') or nullif(btrim(account_name),'') is null then
    raise exception 'Conta inválida' using errcode='22023';
  end if;
  if not exists(select from public.organization_members m where m.organization_id=org
    and m.user_id=auth.uid() and m.role in('owner','member')) then
    raise exception 'Permissão insuficiente' using errcode='42501';
  end if;
  insert into public.marketplace_accounts(organization_id,channel,name)
    values(org,provider,btrim(account_name)) returning id into account;
  return account;
end $$;

create schema mp_private;
revoke all on schema mp_private from public,anon,authenticated,service_role;

create table mp_private.accounts(
  org uuid not null,channel text not null default 'MP' check(channel='MP'),account uuid not null,
  seller text unique not null check(seller~'^[1-9][0-9]{0,31}$'),actor uuid not null references auth.users,
  cipher text not null,token_ref uuid unique not null default gen_random_uuid(),expires_at timestamptz not null,
  rotation uuid,recovery boolean not null default false,
  primary key(org,account),
  foreign key(org,channel,account) references public.marketplace_accounts on delete cascade
);

create table mp_private.transactions(
  hash text primary key references public.integration_oauth(state_hash) on delete cascade,
  session text not null,verifier text not null,actor uuid not null references auth.users,handoff_until timestamptz
);

create table mp_private.webhook_events(
  event_id uuid primary key references public.webhook_inbox(id) on delete cascade,
  resource_kind text not null check(resource_kind='payment'),
  resource_id text not null check(resource_id~'^[1-9][0-9]{0,31}$'),
  payload jsonb not null check(jsonb_typeof(payload)='object' and pg_column_size(payload)<=4096
    and payload-array['action','dataId','notificationId','type']='{}'::jsonb
    and payload->>'type'='payment' and nullif(payload->>'action','') is not null
    and payload->>'dataId'=resource_id and nullif(payload->>'notificationId','') is not null)
);
create table mp_private.order_links(
  org uuid not null,mp_channel text not null default 'MP' check(mp_channel='MP'),mp_account uuid not null,
  external_reference text not null check(btrim(external_reference)<>'' and length(external_reference)<=128),
  order_id uuid not null,marketplace_channel text not null check(marketplace_channel in('ML','Shopee')),
  marketplace_account_id uuid not null,
  primary key(org,mp_account,external_reference),unique(org,mp_account,order_id),
  foreign key(org,mp_channel,mp_account) references public.marketplace_accounts(organization_id,channel,id) on delete cascade,
  foreign key(org,marketplace_channel,marketplace_account_id)
    references public.marketplace_accounts(organization_id,channel,id) on delete cascade,
  foreign key(org,order_id) references public.orders(organization_id,id) on delete cascade
);
create table mp_private.payment_reviews(
  org uuid not null,mp_account uuid not null,external_reference text not null,
  external_payment_id text not null check(external_payment_id~'^[1-9][0-9]{0,31}$'),
  reason text not null check(reason in('charged_back_without_refund')),
  created_at timestamptz not null default now(),
  primary key(org,mp_account,external_payment_id,reason),
  foreign key(org,mp_account,external_reference)
    references mp_private.order_links(org,mp_account,external_reference) on delete cascade
);

create function mp_private.enforce_order_link() returns trigger language plpgsql set search_path='' as $$
begin
  if not exists(select from public.orders o where o.organization_id=new.org and o.id=new.order_id
    and o.channel=new.marketplace_channel and o.marketplace_account_id=new.marketplace_account_id) then
    raise exception 'Vínculo de pagamento não corresponde ao pedido' using errcode='23503';
  end if;
  return new;
end $$;
create trigger enforce_order_link before insert or update on mp_private.order_links
  for each row execute function mp_private.enforce_order_link();

create function mp_private.resolve_order_link(
  requested_org uuid,requested_mp_account uuid,requested_reference text,
  requested_channel text,requested_marketplace_account uuid
) returns table(channel text,external_order_id text)
language sql stable set search_path='' as $$
  select o.channel,o.external_order_id from mp_private.order_links l
  join public.orders o on o.organization_id=l.org and o.id=l.order_id
    and o.channel=l.marketplace_channel and o.marketplace_account_id=l.marketplace_account_id
  where l.org=requested_org and l.mp_account=requested_mp_account
    and l.external_reference=requested_reference and l.marketplace_channel=requested_channel
    and l.marketplace_account_id=requested_marketplace_account
$$;
alter table mp_private.accounts enable row level security;
alter table mp_private.transactions enable row level security;
alter table mp_private.webhook_events enable row level security;
alter table mp_private.order_links enable row level security;
alter table mp_private.payment_reviews enable row level security;

create function mp_private.record_event(
  incoming_seller_id text,incoming_event_key text,incoming_resource_kind text,
  incoming_resource_id text,incoming_payload jsonb
) returns boolean language plpgsql set search_path='' as $$
declare connected mp_private.accounts;received uuid;
begin
  if incoming_seller_id!~'^[1-9][0-9]{0,31}$' or nullif(btrim(incoming_event_key),'') is null
    or incoming_resource_kind<>'payment' or incoming_resource_id!~'^[1-9][0-9]{0,31}$'
    or jsonb_typeof(incoming_payload)<>'object' or pg_column_size(incoming_payload)>4096 then
    raise exception 'Evento Mercado Pago inválido' using errcode='22023';
  end if;
  select * into strict connected from mp_private.accounts where seller=incoming_seller_id;
  insert into public.webhook_inbox(organization_id,channel,account_id,event_key)
    values(connected.org,'MP',connected.account,incoming_event_key)
    on conflict on constraint webhook_inbox_organization_id_channel_account_id_event_key_key
    do nothing returning id into received;
  if received is null then return false; end if;
  insert into mp_private.webhook_events values(
    received,incoming_resource_kind,incoming_resource_id,incoming_payload
  );
  with queued as(insert into public.sync_jobs(event_id) values(received) returning id)
    insert into public.integration_audit(job_id,action) select id,'queued' from queued;
  return true;
end $$;

create function mp_private.disconnect_account(org_id uuid,account_id uuid,actor_id uuid)
returns boolean language plpgsql set search_path='' as $$
begin
  if not exists(select from public.organization_members m where m.organization_id=org_id and m.user_id=actor_id
    and m.role in('owner','member')) then raise exception 'Permissão insuficiente' using errcode='42501'; end if;
  delete from mp_private.accounts where org=org_id and account=account_id;
  if not found then return false; end if;
  delete from public.integration_token_refs where organization_id=org_id and channel='MP' and account_id=$2;
  update public.marketplace_accounts set status='disconnected',payment_read_enabled=false,refund_read_enabled=false
    where organization_id=org_id and channel='MP' and id=account_id;
  return true;
end $$;

create function mp_private.claim_jobs(worker_id text,"limit" integer)
returns setof public.sync_jobs language plpgsql security definer set search_path='' as $$
declare job public.sync_jobs;
begin
  if nullif(btrim(worker_id),'') is null or $2 not between 1 and 100 then raise exception 'Parâmetros inválidos'; end if;
  for job in with ready as(
    select j.id from public.sync_jobs j join public.webhook_inbox e on e.id=j.event_id
    where e.channel='MP' and j.status in('queued','running') and j.available_at<=clock_timestamp()
    order by j.available_at,j.id limit $2 for update of j skip locked
  ) update public.sync_jobs j set status='running',worker_id=$1,attempt=j.attempt+1,
      available_at=clock_timestamp()+interval '5 minutes' from ready where j.id=ready.id returning j.* loop
    update public.sync_attempts set outcome='expired',ended_at=clock_timestamp()
      where job_id=job.id and attempt=job.attempt-1 and ended_at is null;
    insert into public.sync_attempts(job_id,attempt,worker_id) values(job.id,job.attempt,$1);
    insert into public.integration_audit(job_id,action) values(job.id,'claimed');
    return next job;
  end loop;
end $$;

revoke all on all tables in schema mp_private from public,anon,authenticated,service_role;
revoke all on all functions in schema mp_private from public,anon,authenticated,service_role;
revoke all on function public.create_marketplace_account(uuid,text,text) from public,anon,service_role;
grant execute on function public.create_marketplace_account(uuid,text,text) to authenticated;
