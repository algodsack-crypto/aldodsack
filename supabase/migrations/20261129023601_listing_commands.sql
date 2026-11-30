alter table public.marketplace_accounts add column listing_write_enabled boolean not null default false;

create table public.listing_commands (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null, channel text not null,
  account_id uuid not null, external_listing_id text not null, external_variation_id text not null,
  kind text not null check (kind in ('price','status')),
  payload jsonb not null check (jsonb_typeof(payload)='object'),
  idempotency_key text not null check (btrim(idempotency_key) <> ''),
  status text not null default 'draft' check (status in ('draft','queued','running','done','failed')),
  error_message text, requested_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(), completed_at timestamptz,
  available_at timestamptz not null default now(), attempt integer not null default 0,
  worker_id uuid, lease_expires_at timestamptz, unique (organization_id,idempotency_key)
);
create index listing_commands_queue_idx on public.listing_commands(status,created_at) where status in ('queued','running');
alter table public.listing_commands enable row level security;
revoke all on public.listing_commands from public,anon,authenticated,service_role;
grant select on public.listing_commands to authenticated;
grant select,insert,update,delete on public.listing_commands to service_role;
create policy organization_read on public.listing_commands for select to authenticated using (
  organization_id in (select m.organization_id from public.organization_members m)
);

create or replace function public.request_listing_command(
  org_id uuid, provider text, marketplace_account_id uuid, listing_id text,
  variation_id text, command_kind text, command_payload jsonb, command_key text
) returns uuid language plpgsql security definer set search_path='' as $$
declare command_id uuid; prior public.listing_commands; initial_status text;
begin
  if auth.uid() is null or not exists (
    select 1 from public.organization_members m where m.organization_id=org_id
      and m.user_id=auth.uid() and m.role in ('owner','member')
  ) then raise exception using errcode='42501',message='Not authorized'; end if;
  if command_kind='price' and not (
    jsonb_typeof(command_payload->'price')='number' and (command_payload->>'price')::numeric>=0
      and (command_payload->>'price')::numeric=round((command_payload->>'price')::numeric,2)
  ) then raise exception using errcode='22023',message='Invalid price';
  elsif command_kind='status' and coalesce(command_payload->>'status','') not in ('active','paused') then
    raise exception using errcode='22023',message='Invalid status';
  elsif command_kind not in ('price','status') then
    raise exception using errcode='22023',message='Invalid command kind';
  end if;
  if btrim(coalesce(command_key,''))='' then raise exception using errcode='22023',message='Invalid idempotency key'; end if;
  if not exists(select 1 from public.listing_variations v where
    (v.organization_id,v.channel,v.account_id,v.external_listing_id,v.external_variation_id)=
    (org_id,provider,marketplace_account_id,listing_id,variation_id)) then
    raise exception using errcode='23503',message='Listing variation not found';
  end if;
  select case when a.status='connected' and a.listing_write_enabled then 'queued' else 'draft' end
    into strict initial_status from public.marketplace_accounts a
    where (a.organization_id,a.channel,a.id)=(org_id,provider,marketplace_account_id);
  insert into public.listing_commands(organization_id,channel,account_id,external_listing_id,
    external_variation_id,kind,payload,idempotency_key,requested_by,status)
  values(org_id,provider,marketplace_account_id,listing_id,variation_id,command_kind,
    command_payload,command_key,auth.uid(),initial_status)
  on conflict(organization_id,idempotency_key) do nothing
  returning id into command_id;
  if command_id is null then
    select c.* into strict prior from public.listing_commands c
      where c.organization_id=org_id and c.idempotency_key=command_key;
    if (prior.channel,prior.account_id,prior.external_listing_id,prior.external_variation_id,prior.kind,prior.payload,prior.requested_by)
      is distinct from (provider,marketplace_account_id,listing_id,variation_id,command_kind,command_payload,auth.uid()) then
      raise exception using errcode='22023',message='Idempotency key already belongs to another command';
    end if;
    command_id:=prior.id;
  end if;
  return command_id;
end $$;
revoke all on function public.request_listing_command(uuid,text,uuid,text,text,text,jsonb,text) from public,anon;
grant execute on function public.request_listing_command(uuid,text,uuid,text,text,text,jsonb,text) to authenticated;

create or replace function public.queue_listing_drafts() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.status='connected' and new.listing_write_enabled then
    update public.listing_commands set status='queued',available_at=now()
      where organization_id=new.organization_id and channel=new.channel and account_id=new.id and status='draft';
  end if;
  return new;
end$$;
create trigger queue_listing_drafts after update of status,listing_write_enabled on public.marketplace_accounts
  for each row execute function public.queue_listing_drafts();
revoke all on function public.queue_listing_drafts() from public,anon,authenticated;

create or replace function public.claim_listing_command(worker uuid,provider text)
returns setof public.listing_commands language sql security definer set search_path='' as $$
  with candidate as (
    select c.id from public.listing_commands c join public.marketplace_accounts a
      on (a.organization_id,a.channel,a.id)=(c.organization_id,c.channel,c.account_id)
    where (c.status='queued' and c.available_at<=now() or c.status='running' and c.lease_expires_at<now()) and c.channel=provider
      and a.status='connected' and a.listing_write_enabled
    order by c.available_at,c.created_at,c.id for update of c skip locked limit 1
  )
  update public.listing_commands c set status='running',worker_id=worker,attempt=c.attempt+1,
    lease_expires_at=now()+interval '10 minutes'
    from candidate where c.id=candidate.id returning c.*
$$;
revoke all on function public.claim_listing_command(uuid,text) from public,anon,authenticated;
grant execute on function public.claim_listing_command(uuid,text) to service_role;

create view public.operational_activity with(security_invoker=true) as
select m.organization_id,m.created_at,'inventory'::text kind,m.id::text entity_key,v.sku label,
  concat(m.operation,' · ',m.quantity,' unidade(s)') detail
from public.stock_movements m join public.variations v on(v.organization_id,v.id)=(m.organization_id,m.variation_id)
union all
select o.organization_id,o.created_at,'order',o.id::text,o.external_order_id,o.status::text from public.orders o
union all
select c.organization_id,c.created_at,'listing',c.id::text,c.external_listing_id,concat(c.kind,' · ',c.status) from public.listing_commands c;
revoke all on public.operational_activity from public,anon,authenticated,service_role;
grant select on public.operational_activity to authenticated;
