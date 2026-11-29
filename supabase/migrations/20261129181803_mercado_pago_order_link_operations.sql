create table mp_private.order_link_audit(
  id uuid primary key default gen_random_uuid(),org uuid not null,mp_account uuid not null,
  action text not null check(action in('configured','reconfigured','order_linked','disconnected','legacy_removed')),
  marketplace_channel text,marketplace_account_id uuid,external_reference text,actor_id uuid references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp()
);
create index order_link_audit_org_time on mp_private.order_link_audit(org,recorded_at desc,id);

create table mp_private.legacy_order_links(
  org uuid not null,
  mp_channel text not null,
  mp_account uuid not null,
  external_reference text not null,
  order_id uuid not null,
  marketplace_channel text not null,
  marketplace_account_id uuid not null,
  archived_at timestamptz not null default clock_timestamp(),
  archive_reason text not null check(archive_reason in('ambiguous_account_mapping','missing_account_mapping')),
  primary key(org,mp_account,external_reference)
);
comment on table mp_private.legacy_order_links is
  'Recoverable snapshot of pre-operational Mercado Pago order links that cannot satisfy the account mapping constraint.';

create table mp_private.account_links(
  org uuid not null,mp_account uuid not null,marketplace_channel text not null check(marketplace_channel in('ML','Shopee')),
  marketplace_account_id uuid not null,configured_by uuid not null references auth.users(id),updated_at timestamptz not null default now(),
  primary key(org,mp_account),unique(org,mp_account,marketplace_channel,marketplace_account_id),
  foreign key(org,mp_account) references mp_private.accounts(org,account) on delete cascade,
  foreign key(org,marketplace_channel,marketplace_account_id)
    references public.marketplace_accounts(organization_id,channel,id) on delete cascade
);

with unambiguous as(
  select l.org,l.mp_account,min(l.marketplace_channel) marketplace_channel,
    min(l.marketplace_account_id::text)::uuid marketplace_account_id
  from mp_private.order_links l group by l.org,l.mp_account
  having count(distinct (l.marketplace_channel,l.marketplace_account_id))=1
)
insert into mp_private.account_links(org,mp_account,marketplace_channel,marketplace_account_id,configured_by)
select u.org,u.mp_account,u.marketplace_channel,u.marketplace_account_id,a.actor
from unambiguous u join mp_private.accounts a on(a.org,a.account)=(u.org,u.mp_account);

insert into mp_private.order_link_audit(org,mp_account,action,marketplace_channel,marketplace_account_id,external_reference)
select l.org,l.mp_account,'legacy_removed',l.marketplace_channel,l.marketplace_account_id,l.external_reference
from mp_private.order_links l left join mp_private.account_links a on(a.org,a.mp_account)=(l.org,l.mp_account)
  and (a.marketplace_channel,a.marketplace_account_id)=(l.marketplace_channel,l.marketplace_account_id)
where a.mp_account is null;
insert into mp_private.legacy_order_links(org,mp_channel,mp_account,external_reference,order_id,
  marketplace_channel,marketplace_account_id,archive_reason)
select l.org,l.mp_channel,l.mp_account,l.external_reference,l.order_id,l.marketplace_channel,l.marketplace_account_id,
  case when exists(select from mp_private.account_links a where(a.org,a.mp_account)=(l.org,l.mp_account))
    then 'ambiguous_account_mapping' else 'missing_account_mapping' end
from mp_private.order_links l
where not exists(select from mp_private.account_links a
  where(a.org,a.mp_account,a.marketplace_channel,a.marketplace_account_id)=
    (l.org,l.mp_account,l.marketplace_channel,l.marketplace_account_id));
delete from mp_private.order_links l where not exists(select from mp_private.account_links a
  where(a.org,a.mp_account,a.marketplace_channel,a.marketplace_account_id)=
    (l.org,l.mp_account,l.marketplace_channel,l.marketplace_account_id));

alter table mp_private.order_links add constraint order_links_operational_account_fkey
  foreign key(org,mp_account,marketplace_channel,marketplace_account_id)
  references mp_private.account_links(org,mp_account,marketplace_channel,marketplace_account_id) on delete cascade;
alter table mp_private.account_links enable row level security;
alter table mp_private.order_link_audit enable row level security;
alter table mp_private.legacy_order_links enable row level security;
revoke all on mp_private.account_links,mp_private.order_link_audit,mp_private.legacy_order_links
  from public,anon,authenticated,service_role;

create function public.configure_mercado_pago_account_link(
  requested_org uuid,requested_mp_account uuid,requested_channel text,requested_marketplace_account uuid
) returns boolean language plpgsql security definer set search_path='' as $$
declare current_link mp_private.account_links;actor uuid:=auth.uid();
begin
  if actor is null or not exists(select from public.organization_members m where m.organization_id=requested_org
    and m.user_id=actor and m.role in('owner','member')) then
    raise exception 'Permissão insuficiente' using errcode='42501';
  end if;
  if requested_channel not in('ML','Shopee') or not exists(select from public.marketplace_accounts a
    where(a.organization_id,a.channel,a.id)=(requested_org,requested_channel,requested_marketplace_account)) then
    raise exception 'Conta de destino inválida' using errcode='23503';
  end if;
  perform 1 from mp_private.accounts a join public.marketplace_accounts p
    on(p.organization_id,p.channel,p.id)=(a.org,'MP',a.account)
    where a.org=requested_org and a.account=requested_mp_account and p.status='connected' for update of a;
  if not found then raise exception 'Mercado Pago não conectado' using errcode='23503'; end if;
  select * into current_link from mp_private.account_links a
    where a.org=requested_org and a.mp_account=requested_mp_account for update;
  if found and(current_link.marketplace_channel,current_link.marketplace_account_id)=
    (requested_channel,requested_marketplace_account) then return false; end if;
  delete from mp_private.account_links a where a.org=requested_org and a.mp_account=requested_mp_account;
  insert into mp_private.account_links values(requested_org,requested_mp_account,requested_channel,
    requested_marketplace_account,actor,now());
  insert into mp_private.order_link_audit(org,mp_account,action,marketplace_channel,marketplace_account_id,actor_id)
    values(requested_org,requested_mp_account,case when current_link.mp_account is null then 'configured' else 'reconfigured' end,
      requested_channel,requested_marketplace_account,actor);
  return true;
end $$;

create function public.get_mercado_pago_account_link(requested_org uuid,requested_mp_account uuid)
returns table(marketplace_channel text,marketplace_account_id uuid,marketplace_account_name text)
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not exists(select from public.organization_members m
    where m.organization_id=requested_org and m.user_id=auth.uid()) then
    raise exception 'Permissão insuficiente' using errcode='42501';
  end if;
  return query select l.marketplace_channel,l.marketplace_account_id,a.name
    from mp_private.account_links l join public.marketplace_accounts a
      on(a.organization_id,a.channel,a.id)=(l.org,l.marketplace_channel,l.marketplace_account_id)
    where l.org=requested_org and l.mp_account=requested_mp_account;
end $$;

create function mp_private.ensure_order_link(
  requested_org uuid,requested_mp_account uuid,requested_reference text,
  requested_channel text,requested_marketplace_account uuid
) returns table(channel text,external_order_id text)
language plpgsql set search_path='' as $$
declare linked_order uuid;existing_order uuid;inserted_order uuid;link_actor uuid;
begin
  select a.actor into link_actor from mp_private.accounts a join mp_private.account_links l
    on(l.org,l.mp_account)=(a.org,a.account) where a.org=requested_org and a.account=requested_mp_account
      and(l.marketplace_channel,l.marketplace_account_id)=(requested_channel,requested_marketplace_account);
  if not found then raise exception 'account_not_linked' using errcode='23503'; end if;
  select o.id into linked_order from public.orders o where o.organization_id=requested_org
    and o.channel=requested_channel and o.marketplace_account_id=requested_marketplace_account
    and o.external_order_id=requested_reference;
  if not found then return; end if;
  insert into mp_private.order_links(org,mp_account,external_reference,order_id,marketplace_channel,marketplace_account_id)
    values(requested_org,requested_mp_account,requested_reference,linked_order,requested_channel,requested_marketplace_account)
    on conflict on constraint order_links_pkey do nothing returning order_id into inserted_order;
  if inserted_order is null then
    select l.order_id into strict existing_order from mp_private.order_links l
      where l.org=requested_org and l.mp_account=requested_mp_account and l.external_reference=requested_reference;
    if existing_order<>linked_order then raise exception 'ambiguous_order_link' using errcode='23505'; end if;
  else
    insert into mp_private.order_link_audit(org,mp_account,action,marketplace_channel,marketplace_account_id,
      external_reference,actor_id) values(requested_org,requested_mp_account,'order_linked',requested_channel,
      requested_marketplace_account,requested_reference,link_actor);
  end if;
  return query select o.channel,o.external_order_id from public.orders o where o.id=linked_order and o.organization_id=requested_org;
end $$;

create or replace function mp_private.disconnect_account(org_id uuid,account_id uuid,actor_id uuid)
returns boolean language plpgsql set search_path='' as $$
declare removed mp_private.account_links;deleted boolean;
begin
  if not exists(select from public.organization_members m where m.organization_id=org_id and m.user_id=actor_id
    and m.role in('owner','member')) then raise exception 'Permissão insuficiente' using errcode='42501'; end if;
  select * into removed from mp_private.account_links l where l.org=org_id and l.mp_account=account_id;
  if found then
    insert into mp_private.order_link_audit(org,mp_account,action,marketplace_channel,marketplace_account_id,actor_id)
      values(org_id,account_id,'disconnected',removed.marketplace_channel,removed.marketplace_account_id,actor_id);
  end if;
  delete from mp_private.accounts a where a.org=org_id and a.account=account_id;
  deleted:=found;
  if not deleted then return false; end if;
  delete from public.integration_token_refs r where r.organization_id=org_id and r.channel='MP' and r.account_id=$2;
  update public.marketplace_accounts p set status='disconnected',payment_read_enabled=false,refund_read_enabled=false
    where p.organization_id=org_id and p.channel='MP' and p.id=account_id;
  return true;
end $$;

revoke all on function public.configure_mercado_pago_account_link(uuid,uuid,text,uuid),
  public.get_mercado_pago_account_link(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.configure_mercado_pago_account_link(uuid,uuid,text,uuid),
  public.get_mercado_pago_account_link(uuid,uuid) to authenticated;
revoke all on function mp_private.ensure_order_link(uuid,uuid,text,text,uuid),
  mp_private.disconnect_account(uuid,uuid,uuid) from public,anon,authenticated,service_role;
