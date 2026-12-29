-- FULL inventory is provider-owned. Never add these observations to physical ERP balances.
create table ml_private.full_control(
  org uuid not null, account uuid not null, primary key(org,account),
  foreign key(org,account) references ml_private.accounts on delete cascade,
  paused boolean not null default false, cycle uuid unique, queued timestamptz, started timestamptz, finished timestamptz,
  successful timestamptz, errors jsonb not null default '[]', cursor_state jsonb not null default '{}',
  settings jsonb not null default '{"days":30,"period":30,"lead":0,"safety":0,"idle":30,"aging":60}',
  alerts jsonb not null default '[]'
);
create table ml_private.full_items(
  org uuid not null,account uuid not null,mlb text not null,variant text not null,inventory text,
  restricted boolean not null default false,meta jsonb not null default '{}',checked timestamptz not null default now(),
  primary key(org,account,mlb,variant),foreign key(org,account) references ml_private.accounts on delete cascade
);
create index full_by_inventory on ml_private.full_items(org,account,inventory);
create table ml_private.full_stock(
  org uuid not null,account uuid not null,inventory text not null,stock jsonb,observed timestamptz,positive_since date,plan jsonb,
  primary key(org,account,inventory),foreign key(org,account) references ml_private.accounts on delete cascade
);
create table ml_private.full_operations(
  org uuid not null,account uuid not null,id text not null,occurred timestamptz not null,info jsonb not null,
  primary key(org,account,id),foreign key(org,account) references ml_private.accounts on delete cascade
);
create index full_by_time on ml_private.full_operations(org,account,occurred desc);
create table ml_private.full_orders(
  org uuid not null,account uuid not null,id text not null,day date not null,modified timestamptz not null,
  shipment text,is_full boolean,lines jsonb not null,checked timestamptz,
  primary key(org,account,id),foreign key(org,account) references ml_private.accounts on delete cascade
);
create index full_by_date on ml_private.full_orders(org,account,day desc);
create table ml_private.full_records(
  org uuid not null,account uuid not null,id uuid not null,kind text not null,info jsonb not null,
  actor uuid not null,changed timestamptz not null default now(),
  primary key(org,account,id),foreign key(org,account) references ml_private.accounts on delete cascade
);
do $$declare t text; begin
  foreach t in array array['full_control','full_items','full_stock','full_operations','full_orders','full_records'] loop
    execute format('alter table ml_private.%I enable row level security',t);
    execute format('revoke all on ml_private.%I from public,anon,authenticated,service_role',t);
  end loop;
end $$;
create function ml_private.full_access(o uuid,a uuid) returns boolean language sql stable set search_path='' as $$
 select public.has_permission('inventory','read',o) and public.has_permission('orders','read',o)
    and public.has_permission('reports','read',o) and exists(select from ml_private.accounts where org=o and account=a)
$$;
revoke all on function ml_private.full_access(uuid,uuid) from public,anon,authenticated,service_role;

create function public.full_accounts(org_id uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'connected',p.status='connected' and not m.recovery,
   'manage',public.has_permission('inventory','transfer',org_id),'admin',public.has_permission('settings','write',org_id),
   'export',public.has_permission('reports','export',org_id)) order by p.name,p.id),'[]')
 from public.marketplace_accounts p join ml_private.accounts m on (m.org,m.account)=(p.organization_id,p.id)
 where p.organization_id=org_id and p.channel='ML' and ml_private.full_access(org_id,p.id)
$$;
revoke all on function public.full_accounts(uuid) from public,anon,service_role;
grant execute on function public.full_accounts(uuid) to authenticated;

create function public.full_save(org_id uuid,account_id uuid,command text,payload jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare k uuid; prev ml_private.full_records;
begin
 if not ml_private.full_access(org_id,account_id) or not public.has_permission('inventory','transfer',org_id)
   then raise exception 'Acesso negado' using errcode='42501';end if;
 if payload is null or jsonb_typeof(payload)<>'object' or octet_length(payload::text)>6000
   then raise exception 'Dados inválidos' using errcode='22023';end if;
 if command='settings' then
   if not public.has_permission('settings','write',org_id) then raise exception 'Acesso negado' using errcode='42501';end if;
   if not coalesce(payload ?& array['days','period','lead','safety','idle','aging']
     and not exists(select from jsonb_each(payload) j where j.key not in ('days','period','lead','safety','idle','aging')
       or jsonb_typeof(value)<>'number' or value::text!~'^[0-9]{1,3}$')
     and (payload->>'days')::int in (7,15,30,45,60) and (payload->>'period')::int in (7,15,30,60,90)
     and (payload->>'lead')::int<=90 and (payload->>'safety')::int<=90
     and (payload->>'idle')::int between 1 and 90 and (payload->>'aging')::int between 1 and 365,false)
     then raise exception 'Configuração inválida' using errcode='22023';end if;
   insert into ml_private.full_control(org,account,settings) values(org_id,account_id,payload)
     on conflict(org,account) do update set settings=excluded.settings;
 elsif command='record' then
   if not coalesce(payload ?& array['id','kind','category','state','item','notes','ref','qty','due','value']
     and payload->>'kind' in ('issue','cost','withdrawal') and payload->>'state' in ('open','closed','cancelled')
     and length(trim(payload->>'category')) between 1 and 80
     and jsonb_typeof(payload->'qty')='number' and payload->>'qty' ~ '^[0-9]{1,8}$'
     and (payload->>'kind'<>'withdrawal' or (payload->>'qty')::int>0)
     and (payload->>'kind'<>'cost' or (jsonb_typeof(payload->'value')='number'
       and payload->>'state' in ('open','cancelled') and payload->>'due' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       and exists(select from ml_private.full_items i where (i.org,i.account)=(org_id,account_id)
          and i.mlb||':'||i.variant=payload->>'item')))
     and (payload->'value'='null'::jsonb or (jsonb_typeof(payload->'value')='number' and payload->>'value'~'^[0-9]{1,12}$'))
     and (payload->>'due'='' or (payload->>'due')::date is not null)
     and not exists(select from jsonb_each(payload) j where j.key not in ('value','qty') and jsonb_typeof(value)<>'string'),false)
     then raise exception 'Registro inválido' using errcode='22023';end if;
   if payload->>'kind'='cost' and not public.has_permission('settings','write',org_id)
      then raise exception 'Acesso negado' using errcode='42501';end if;
   k:=(payload->>'id')::uuid;
   perform pg_advisory_xact_lock(hashtextextended(k::text,0));
   select * into prev from ml_private.full_records where (org,account,id)=(org_id,account_id,k) for update;
   if found and (prev.kind<>payload->>'kind' or prev.info->>'state'<>'open') then
     raise exception 'Registro já encerrado' using errcode='22023';end if;
   insert into ml_private.full_records(org,account,id,kind,info,actor)
     values(org_id,account_id,k,payload->>'kind',payload,auth.uid())
     on conflict(org,account,id) do update set info=excluded.info,actor=auth.uid(),changed=now();
 else raise exception 'Operação inválida' using errcode='22023';end if;
 insert into public.organization_audit_log(organization_id,actor_id,action,details)
   values(org_id,auth.uid(),'full.'||command,jsonb_build_object('account',account_id,'id',k,'state',payload->>'state','kind',payload->>'kind'));
end $$;
revoke all on function public.full_save(uuid,uuid,text,jsonb) from public,anon,service_role;
grant execute on function public.full_save(uuid,uuid,text,jsonb) to authenticated;
