-- The scheduler is opt-in per connected seller. No public RPC can enable it.
create table ml_private.invoice_automation (
  org uuid not null, account uuid not null, enabled boolean not null default false,
  cycle uuid unique, queued_at timestamptz, started_at timestamptz, finished_at timestamptz,
  used integer not null default 0 check (used between 0 and 50), summary jsonb,
  primary key(org,account), foreign key(org,account) references ml_private.accounts(org,account) on delete cascade
);
create table ml_private.invoice_checks (
  org uuid not null, account uuid not null, group_key text not null,
  checked_at timestamptz not null default now(), check_after timestamptz not null,
  primary key(org,account,group_key),
  foreign key(org,account) references ml_private.invoice_automation(org,account) on delete cascade
);
alter table ml_private.invoice_automation enable row level security;
alter table ml_private.invoice_checks enable row level security;
revoke all on ml_private.invoice_automation,ml_private.invoice_checks from public,anon,authenticated,service_role;
alter table ml_private.invoice_attempts
  add column generation integer not null default 1,
  add column next_check timestamptz,
  add column last_cycle uuid;
create index invoice_attempt_members on ml_private.invoice_attempts using gin(order_ids);

-- Commit the reservation before contacting ML. Elapsed time never releases it.
create function ml_private.reserve_invoice_attempts(p_org uuid,p_account uuid,p_key text,p_ids jsonb,
  p_cycle uuid default null,p_generation integer default 0)
returns table(generation integer) language plpgsql set search_path='' as $$
declare prior ml_private.invoice_attempts%rowtype; n integer:=jsonb_array_length(p_ids);
begin
  if n is null or n not between 1 and 50 or p_key !~ '^(pack|order):[1-9][0-9]*$'
    or (p_key like 'order:%' and (n<>1 or p_key<>'order:'||(p_ids->>0)))
    or (select count(distinct id) from jsonb_array_elements_text(p_ids) id where id ~ '^[1-9][0-9]*$')<>n
    then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('invoice/'||p_org::text||'/'||p_account::text,0));
  select * into prior from ml_private.invoice_attempts a
    where (a.org,a.account,a.group_key)=(p_org,p_account,p_key) for update;
  if found then
    if prior.status<>'rejected' or not (prior.order_ids @> p_ids and p_ids @> prior.order_ids)
      or prior.error_code in ('408','409','425')
      or (p_cycle is not null and (prior.generation<>p_generation or prior.last_cycle=p_cycle
        or prior.next_check is null or prior.next_check>now() or prior.error_code not in ('429','temporary')))
      then return; end if;
  elsif p_generation<>0 then return;
  end if;
  -- A changed pack id must not bypass the original reservation.
  if exists(select from ml_private.invoice_attempts a where (a.org,a.account)=(p_org,p_account)
    and a.group_key<>p_key and a.order_ids ?| array(select jsonb_array_elements_text(p_ids))) then return;end if;
  if p_cycle is not null then
    update ml_private.invoice_automation set used=used+n
      where (org,account,cycle)=(p_org,p_account,p_cycle) and enabled and started_at is not null
        and finished_at is null and queued_at>clock_timestamp()-interval '5 minutes' and used+n<=50;
    if not found then return;end if;
  end if;
  return query
    insert into ml_private.invoice_attempts as a(org,account,group_key,order_ids,status,next_check,last_cycle)
      values(p_org,p_account,p_key,p_ids,'started',now()+interval '4 minutes',p_cycle)
      on conflict on constraint invoice_attempts_pkey do update set status='started',generation=a.generation+1,
        updated_at=now(),error_code=null,invoice_id=null,last_cycle=p_cycle,next_check=excluded.next_check
      where a.status='rejected' returning a.generation;
end $$;
revoke all on function ml_private.reserve_invoice_attempts(uuid,uuid,text,jsonb,uuid,integer) from public,anon,authenticated,service_role;

-- A single-use random cycle is the only input accepted from pg_net. The handler
-- derives the account and orders from private tables, never from the request.
create function ml_private.schedule_invoices() returns void language plpgsql set search_path='' as $$
declare target text; ticket uuid;
begin
  if not exists(select from ml_private.invoice_automation where enabled) then return;end if;
  select rtrim(decrypted_secret,'/') into strict target from vault.decrypted_secrets where name='project_url';
  for ticket in
    update ml_private.invoice_automation a set cycle=gen_random_uuid(), queued_at=now(),started_at=null,
      finished_at=null,used=0,summary=null
    from ml_private.accounts m join public.marketplace_accounts p
      on (p.organization_id,p.channel,p.id)=(m.org,'ML',m.account)
    where (a.org,a.account)=(m.org,m.account) and a.enabled and not m.recovery and p.status='connected'
      and (a.queued_at is null or date_bin('5 minutes',a.queued_at,timestamptz '2000-01-01 UTC') <
        date_bin('5 minutes',now(),timestamptz '2000-01-01 UTC'))
    returning a.cycle
  loop
    perform net.http_post(url:=target||'/functions/v1/mercado-livre-invoices',
      headers:='{"Content-Type":"application/json"}'::jsonb,
      body:=jsonb_build_object('action','automatic','cycle',ticket),timeout_milliseconds:=140000);
  end loop;
end $$;
revoke all on function ml_private.schedule_invoices() from public,anon,authenticated,service_role;
do $$begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    execute 'select cron.schedule($1,$2,$3)' using 'algod-automatic-invoices','*/5 * * * *',
      'select ml_private.schedule_invoices()';
  end if;
end $$;

-- The marketplace worker receives sales even when no desktop has opened the agenda.
-- Use local data for prioritisation only. The worker verifies eligibility live.
create function ml_private.invoice_candidates(p_org uuid,p_account uuid)
returns table(key text,ids text[],generation integer,invoice_id text,error_code text)
language sql stable set search_path='' as $$
  with sales as (
    select s.id,coalesce('pack:'||nullif(s.payload->>'pack',''),'order:'||s.id) as k,s.updated,
      coalesce(a.shipment_substatus,b.shipment_substatus) as sub,
      coalesce(a.shipment_status,b.shipment_status) as st,
      coalesce(a.dispatch_at,b.dispatch_at) as due,
      coalesce(a.label_available_at,b.label_available_at) as release_at
    from ml_private.fiscal_sales s
    left join public.orders o on (o.organization_id,o.channel,o.external_order_id)=(s.org,'ML',s.id)
    left join ml_private.fiscal_agenda a on (a.org,a.order_id)=(s.org,o.id)
    left join ml_private.fiscal_snapshot_agenda b on (b.org,b.account,b.external_order_id)=(s.org,s.account,s.id)
    where s.org=p_org and s.account=p_account and s.payload->>'status'='paid'
      and (o.id is null or (o.status='paid' and o.marketplace_account_id=p_account))
      and coalesce(a.logistic_type,b.logistic_type,'')<>'fulfillment'
      and coalesce(a.remote_order_status,b.remote_order_status,'paid')='paid'
      and s.id ~ '^[1-9][0-9]*$'
  ), packs as (
    select k,array_agg(id order by id) members,min(due) deadline,max(updated) modified,
      bool_or(sub='invoice_pending') pending
    from sales
    where coalesce(st,'pending') in ('pending','ready_to_ship','handling')
      and coalesce(sub,'') not in ('dropped_off','picked_up','in_hub','in_warehouse','printed','ready_to_print')
      and (sub is distinct from 'buffered' or release_at is null or release_at<=now())
    group by k having count(*)<=50
  )
  select p.k,p.members,coalesce(t.generation,0),t.invoice_id,t.error_code
  from packs p left join ml_private.invoice_attempts t on (t.org,t.account,t.group_key)=(p_org,p_account,p.k)
    left join ml_private.invoice_checks c on (c.org,c.account,c.group_key)=(p_org,p_account,p.k)
  where (t.org is null or (t.status='rejected' and t.error_code in ('temporary','429') and t.next_check<=now()))
    and (c.org is null or c.check_after<=now() or c.checked_at<p.modified)
  order by (t.org is not null) desc,p.pending desc nulls last,c.checked_at nulls first,p.deadline,p.modified desc,p.k
  limit 100
$$;
revoke all on function ml_private.invoice_candidates(uuid,uuid) from public,anon,authenticated,service_role;
