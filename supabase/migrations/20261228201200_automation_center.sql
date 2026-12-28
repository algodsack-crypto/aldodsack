-- Per-seller controls. Never expose the invoice ticket, provider payload or cron commands.
create table ml_private.automation_controls(
  org uuid not null,account uuid not null,kind text not null check(kind in ('orders','stock','recovery')),
  paused boolean not null default false,
  primary key(org,account,kind),foreign key(org,account) references ml_private.accounts(org,account) on delete cascade
);
create table ml_private.automation_log(
  org uuid not null,account uuid not null,kind text not null,event text not null,
  at_time timestamptz not null default clock_timestamp(),total int not null default 0,errors int not null default 0,
  foreign key(org,account) references ml_private.accounts(org,account) on delete cascade
);
create index automation_recent on ml_private.automation_log(org,account,kind,at_time desc);
create index automation_sync_recent on public.sync_jobs(organization_id,account_id,updated_at desc)
  where channel='ML' and job_kind in ('inbox','stock_write','reconcile');
alter table ml_private.automation_controls enable row level security;
alter table ml_private.automation_log enable row level security;
revoke all on ml_private.automation_controls,ml_private.automation_log from public,anon,authenticated,service_role;

create function ml_private.log_invoice_cycle() returns trigger language plpgsql set search_path='' as $$
begin
  if new.finished_at is not null and new.finished_at is distinct from old.finished_at then
    insert into ml_private.automation_log(org,account,kind,event,at_time,total,errors)
      values(new.org,new.account,'invoices','completed',new.finished_at,
        coalesce((new.summary->>'submitted')::int,0),coalesce((new.summary->>'errors')::int,0));
  elsif old.queued_at is not null and old.finished_at is null and new.cycle is distinct from old.cycle then
    insert into ml_private.automation_log(org,account,kind,event,at_time,total,errors)
      values(new.org,new.account,'invoices','timeout',old.queued_at,old.used,1);
  end if;
  return new;
end $$;
revoke all on function ml_private.log_invoice_cycle() from public,anon,authenticated,service_role;
create trigger automation_invoice_history after update of finished_at,cycle on ml_private.invoice_automation
  for each row execute function ml_private.log_invoice_cycle();
insert into ml_private.automation_log(org,account,kind,event,at_time,total,errors)
  select org,account,'invoices','completed',finished_at,coalesce((summary->>'submitted')::int,0),
    coalesce((summary->>'errors')::int,0) from ml_private.invoice_automation where finished_at is not null;
create or replace function ml_private.claim_jobs(worker_id text, "limit" integer, provider text)
returns setof public.sync_jobs language plpgsql security definer set search_path = '' as $$
declare job public.sync_jobs;
begin
  if nullif(btrim(worker_id),'') is null or $2 is null or $2 not between 1 and 100 then
    raise exception 'Parâmetros de processamento inválidos';
  end if;
  for job in
    with ready as (
      select j.id from public.sync_jobs j join public.webhook_inbox e on e.id=j.event_id
      where ($3 is null or e.channel=$3) and status in ('queued','running') and available_at <= clock_timestamp()
        and not exists (
          select from ml_private.automation_controls c
          where e.channel='ML' and (c.org,c.account)=(e.organization_id,e.account_id) and c.paused
            and c.kind=case
              when starts_with(e.event_key,'["stock",') then 'stock'
              when (starts_with(e.event_key,'["orders_v2",') or starts_with(e.event_key,'["orders_scan",'))
                and strpos(e.event_key,'"fiscal-retry"')=0 then 'orders'
            end
        )
      order by available_at,j.id limit $2 for update of j skip locked
    )
    update public.sync_jobs j set status='running', worker_id=$1, attempt=j.attempt+1,
      available_at=clock_timestamp()+interval '5 minutes'
    from ready where j.id=ready.id returning j.*
  loop
    update public.sync_attempts set outcome='expired', ended_at=clock_timestamp()
      where job_id=job.id and attempt=job.attempt-1 and ended_at is null;
    insert into public.sync_attempts (job_id,attempt,worker_id) values (job.id,job.attempt,$1);
    insert into public.integration_audit (job_id,action) values (job.id,'claimed');
    return next job;
  end loop;
end $$;

create or replace function public.claim_sync_reconciliation_jobs(worker_id text,"limit" integer)
returns setof public.sync_jobs language plpgsql security definer set search_path='' as $$
declare job public.sync_jobs;
begin
  if nullif(btrim(worker_id),'') is null or $2 not between 1 and 100 then
    raise exception 'Parâmetros de processamento inválidos' using errcode='22023';
  end if;
  perform public.reclaim_expired_sync_leases();
  for job in
    with ready as(
      select j.id from public.sync_jobs j where job_kind<>'inbox' and status='pending' and available_at<=clock_timestamp()
        and not exists (
          select from ml_private.automation_controls c
          where j.channel='ML' and j.job_kind in ('stock_write','reconcile')
            and (c.org,c.account)=(j.organization_id,j.account_id) and c.kind='stock' and c.paused
        )
      order by priority desc,available_at,id limit $2 for update skip locked
    ) update public.sync_jobs j set status='leased',worker_id=$1,attempt=j.attempt+1,
      lease_expires_at=clock_timestamp()+interval '5 minutes',updated_at=clock_timestamp()
      from ready where j.id=ready.id returning j.*
  loop
    insert into public.sync_job_attempts(job_id,attempt,worker_id) values(job.id,job.attempt,$1);
    return next job;
  end loop;
end $$;

-- The calling RPC checks authorization, pause state and rate limits.
create or replace function ml_private.request_sync_now(p_org uuid,p_account uuid,p_kind text)
returns integer language plpgsql set search_path='' as $$
declare end_ms bigint; inserted integer;
begin
  if p_kind='orders' then
    if not exists (
      select from public.marketplace_accounts a
      join ml_private.accounts m on (m.org,m.channel,m.account)=(a.organization_id,a.channel,a.id)
      where (a.organization_id,a.channel,a.id)=(p_org,'ML',p_account)
        and a.status='connected' and a.capabilities ? 'orders.read'
        and not m.recovery and m.warehouse is not null
    ) then return 0; end if;

    -- importOrderRange takes Unix milliseconds and searches by order creation time.
    end_ms:=floor(extract(epoch from now())*1000)::bigint;
    return public.record_integration_event(p_org,'ML',p_account,
      jsonb_build_array('orders_scan',end_ms-600000,end_ms)::text)::integer;
  elsif p_kind is distinct from 'stock' then
    raise exception 'Tipo de sincronização inválido' using errcode='22023';
  end if;

  insert into public.sync_jobs(organization_id,job_kind,channel,account_id,external_listing_id,
    external_variation_id,variation_id,source_outbox_version,source_version,desired_quantity,payload,idempotency_key,status)
  select m.organization_id,'reconcile',m.channel,m.account_id,m.external_listing_id,m.external_variation_id,
    m.variation_id,o.version,o.version,coalesce(mapped.available,0),
    jsonb_build_object('source_created_at',o.created_at)
      ||case when product.product is null then '{}'::jsonb else jsonb_build_object('product',product.product) end,
    concat('reconcile-now:',floor(extract(epoch from now())/60),':ML:',m.organization_id,':',m.account_id,':',
      m.external_listing_id,':',m.external_variation_id),'pending'
  from public.listing_mappings m join public.marketplace_accounts a
    on (a.organization_id,a.channel,a.id)=(m.organization_id,m.channel,m.account_id)
  left join lateral(select io.version,io.created_at from public.inventory_outbox io where io.organization_id=m.organization_id
    and (io.payload->>'variation_id')::uuid=m.variation_id order by io.version desc limit 1)o on true
  join ml_private.locations location on (location.org,location.account)=(m.organization_id,m.account_id)
  left join ml_private.stock_products product on (product.org,product.channel,product.account,
    product.external_listing_id,product.external_variation_id)=(m.organization_id,m.channel,m.account_id,
    m.external_listing_id,m.external_variation_id)
  left join public.stock_balances mapped on (mapped.organization_id,mapped.variation_id,mapped.warehouse_id)=
    (m.organization_id,m.variation_id,location.warehouse)
  where (m.organization_id,m.channel,m.account_id)=(p_org,'ML',p_account)
    and a.status='connected' and a.capabilities ?& array['stock.read','stock.write']
    and not exists(select from ml_private.stock_exclusions exclusion
      where (exclusion.org,exclusion.channel,exclusion.account,exclusion.external_listing_id,
        exclusion.external_variation_id)=(m.organization_id,m.channel,m.account_id,m.external_listing_id,
        m.external_variation_id))
  order by m.external_listing_id,m.external_variation_id limit 50
  on conflict(idempotency_key) where idempotency_key is not null do nothing;
  get diagnostics inserted = row_count;
  return inserted;
end $$;
revoke all on function ml_private.request_sync_now(uuid,uuid,text) from public,anon,authenticated,service_role;
-- A paid sale found by fiscal discovery can predate the operational webhook.
-- Queue a normal order read, never manufacture a payment or an inventory adjustment.
create function ml_private.retry_pending_for(p_org uuid,p_account uuid)
returns integer language plpgsql set search_path='' as $$
declare queued integer;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('ml_private.retry_pending_orders',0)) then
    return 0;
  end if;
  delete from ml_private.automation_log where at_time<now()-interval '30 days'
    and (p_org is null or (org,account)=(p_org,p_account));
  with active as materialized (
    select m.org,m.account from ml_private.accounts m join public.marketplace_accounts p
      on (p.organization_id,p.channel,p.id)=(m.org,'ML',m.account)
    where p.status='connected' and not m.recovery and m.warehouse is not null
      and (p_org is null or (m.org,m.account)=(p_org,p_account))
      and not exists(select from ml_private.automation_controls c
        where (c.org,c.account,c.kind)=(m.org,m.account,'recovery') and c.paused)
  ), busy as materialized (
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
    join active p on (p.org,p.account)=(s.org,s.account)
    left join ml_private.snapshots operational on
      (operational.org,operational.account,operational.kind,operational.id)=(s.org,s.account,'order',s.id)
    where s.id ~ '^[1-9][0-9]*$' and s.payload->>'status'='paid'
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

  ), issued as materialized (
    select org,account,public.record_integration_event(org,'ML',account,
      jsonb_build_array('orders_v2','/orders/'||id,'fiscal-retry',floor(extract(epoch from now())/300)::bigint)::text) ok
    from ready
  ), saved as (
    insert into ml_private.automation_log(org,account,kind,event,total)
    select a.org,a.account,'recovery','completed',count(i.ok) filter(where i.ok)
      from active a left join issued i using(org,account) group by a.org,a.account returning total
  ) select coalesce(sum(total),0) into queued from saved;
  return queued;
end $$;
revoke all on function ml_private.retry_pending_for(uuid,uuid) from public,anon,authenticated,service_role;
create or replace function ml_private.retry_pending_orders()
returns integer language sql set search_path='' as $$
  select ml_private.retry_pending_for(null,null)
$$;
create function public.automation_center(org_id uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare acc record; routines jsonb; history jsonb; accounts jsonb:='[]'; jobs text[]:='{}';
  may_sync boolean; manage boolean;
begin
  if not public.has_permission('orders','read',org_id) then raise exception 'Sem acesso' using errcode='42501';end if;
  may_sync:=public.has_permission('sync','read',org_id);
  manage:=public.has_permission('settings','write',org_id) and public.has_permission('orders','write',org_id)
    and public.has_permission('sync','retry',org_id);
  if to_regclass('cron.job') is not null then
    execute 'select coalesce(array_agg(jobname::text),array[]::text[]) from cron.job where active' into jobs;
  end if;
  for acc in
    select m.account,p.name,(p.status='connected' and not m.recovery) connected,
      m.stock_enabled and p.capabilities?&array['stock.read','stock.write'] and
        exists(select from ml_private.locations l where (l.org,l.account)=(m.org,m.account)) has_stock,
      m.warehouse is not null and p.capabilities ? 'orders.read' has_orders
    from ml_private.accounts m join public.marketplace_accounts p on (p.organization_id,p.channel,p.id)=(m.org,'ML',m.account)
    where m.org=org_id order by p.name,m.account
  loop
    with types(kind,minutes,scheduler,seq) as (
      values ('invoices',5,'algod-automatic-invoices',1),('orders',1,'aldodsack-sync-scheduler',2),
        ('stock',1,'aldodsack-sync-scheduler',3),('recovery',5,'algod-pending-ml-orders',4)
    ), recent as materialized (
      select case when j.job_kind<>'inbox' or w.event_key like '["stock",%' then 'stock' else 'orders' end kind,
        j.updated_at,j.status
      from public.sync_jobs j left join public.webhook_inbox w on w.id=j.event_id
      where may_sync and j.organization_id=org_id and j.channel='ML' and j.account_id=acc.account
        and j.updated_at>=now()-interval '24 hours'
        and j.job_kind in ('inbox','stock_write','reconcile')
        and (j.job_kind<>'inbox' or w.event_key like '["stock",%' or w.event_key like '["orders_scan",%'
          or (w.event_key like '["orders_v2",%' and w.event_key not like '%"fiscal-retry"%'))
        and j.status<>'superseded'
    ), minutes as (
      select kind,'completed' event,max(updated_at) at_time,count(*)::int total,
        count(*) filter(where status in ('failed','dead_letter','conflict'))::int errors
      from recent where status in ('confirmed','done','failed','dead_letter','conflict')
      group by kind,date_trunc('minute',updated_at)
    ), events as materialized (
      select *,row_number() over(partition by kind order by at_time desc) idx from (
        select * from minutes
        union all
        select l.* from types t cross join lateral (
          select h.kind,h.event,h.at_time,h.total,h.errors from ml_private.automation_log h
          where (h.org,h.account,h.kind)=(org_id,acc.account,t.kind)
            and (may_sync or h.kind='invoices') order by h.at_time desc limit 30
        ) l
      ) logs
    ), overview as (
      select t.*,coalesce(case when t.kind='invoices' then not f.enabled else c.paused end,t.kind='invoices') paused,
        case when t.kind='stock' then acc.has_stock when t.kind in ('recovery','orders') then acc.has_orders else true end configured,
        t.scheduler=any(jobs) scheduled,e.at_time,e.total,coalesce(e.errors,0) errors,
        case when t.kind='invoices' then (f.queued_at is not null and f.finished_at is null and f.queued_at>now()-interval '3 minutes')
          else exists(select from recent where kind=t.kind and status in ('running','processing','leased')) end running,
        case when t.kind='invoices' then f.queued_at is not null and f.finished_at is null and f.queued_at<=now()-interval '3 minutes'
          else false end stalled,
        case when t.kind='invoices' then (select count(*) from ml_private.invoice_attempts a
          where (a.org,a.account)=(org_id,acc.account) and a.next_check is not null)
          else (select count(*) from recent where kind=t.kind and status in ('queued','pending')) end waiting,
        case when t.kind='invoices' and f.queued_at>=date_bin('5 minutes',now(),timestamptz '2000-01-01 UTC') then f.used else 0 end used
      from types t
      left join ml_private.automation_controls c on (c.org,c.account,c.kind)=(org_id,acc.account,t.kind)
      left join ml_private.invoice_automation f on (f.org,f.account)=(org_id,acc.account)
      left join lateral (select * from events where kind=t.kind and event in ('completed','timeout') order by at_time desc limit 1)e on true
      where may_sync or t.kind='invoices'
    )
    select jsonb_agg(jsonb_build_object('kind',kind,'minutes',minutes,'paused',paused,'running',coalesce(running,false),
      'scheduled',scheduled,'configured',coalesce(configured,false),'stalled',stalled,'used',used,'waiting',waiting,
      'last',at_time,'total',total,'errors',errors,'next',case when acc.connected and not paused and scheduled and configured then
      date_bin(make_interval(mins=>minutes),now(),timestamptz '2000-01-01 UTC')+make_interval(mins=>minutes) end) order by seq),
      (select coalesce(jsonb_agg(jsonb_build_object('kind',kind,'event',event,'at',at_time,'total',total,'errors',errors)
        order by at_time desc),'[]'::jsonb) from events where idx<=30)
    into routines,history from overview;
    accounts:=accounts||jsonb_build_array(jsonb_build_object('id',acc.account,'name',acc.name,'connected',acc.connected,
      'canManage',manage,'routines',routines,'history',history));
  end loop;
  return jsonb_build_object('now',now(),'accounts',accounts);
end $$;
revoke all on function public.automation_center(uuid) from public,anon;
grant execute on function public.automation_center(uuid) to authenticated;
create function public.automation_action(org_id uuid,account_id uuid,routine text,command text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare acc record; f ml_private.invoice_automation; stopped boolean; ticket uuid; target text;
  amount integer:=0; slot timestamptz:=date_bin('5 minutes',now(),timestamptz '2000-01-01 UTC');
begin
  if not (public.has_permission('settings','write',org_id) and public.has_permission('orders','write',org_id)
    and public.has_permission('sync','retry',org_id)) then raise exception 'Sem acesso' using errcode='42501';end if;
  if routine is null or routine not in ('invoices','orders','stock','recovery') or command is null
    or command not in ('run','pause','resume') then raise exception 'Ação inválida' using errcode='22023';end if;
  select m.warehouse,m.stock_enabled,p.capabilities into acc from ml_private.accounts m join public.marketplace_accounts p
    on (p.organization_id,p.channel,p.id)=(m.org,'ML',m.account)
    where (m.org,m.account)=(org_id,account_id) and p.status='connected' and not m.recovery;
  if not found then raise exception 'Conta indisponível' using errcode='42501';end if;
  perform pg_advisory_xact_lock(hashtextextended('automation/'||org_id||'/'||account_id||'/'||routine,0));
  if routine='invoices' then
    select * into f from ml_private.invoice_automation where (org,account)=(org_id,account_id) for update;
    stopped:=not coalesce(f.enabled,false);
  else
    stopped:=exists(select from ml_private.automation_controls where (org,account,kind)=(org_id,account_id,routine) and paused);
  end if;
  if command<>'pause' and ((routine in ('orders','recovery') and (acc.warehouse is null or not acc.capabilities ? 'orders.read')) or
    (routine='stock' and not coalesce(acc.stock_enabled and acc.capabilities?&array['stock.read','stock.write'],false)))
    then raise exception 'Verifique a configuração da conta.' using errcode='22023';end if;
  if command in ('pause','resume') then
    if stopped=(command='pause') then raise exception 'Estado já alterado. Atualize a central.' using errcode='22023';end if;
    if routine='invoices' then
      insert into ml_private.invoice_automation(org,account,enabled) values(org_id,account_id,command='resume')
        on conflict(org,account) do update set enabled=excluded.enabled;
    else
      insert into ml_private.automation_controls(org,account,kind,paused) values(org_id,account_id,routine,command='pause')
        on conflict(org,account,kind) do update set paused=excluded.paused;
    end if;
  else
    if stopped then raise exception 'Retome a automação antes de executar.' using errcode='22023';end if;
    if exists(select from ml_private.automation_log where (org,account,kind)=(org_id,account_id,routine)
      and event='run' and at_time>clock_timestamp()-interval '1 minute') then
      raise exception 'Execução já solicitada. Aguarde um minuto.' using errcode='22023';end if;
    if routine='invoices' then
      if f.finished_at is null and f.queued_at>clock_timestamp()-interval '3 minutes' then
        raise exception 'Já existe uma execução em andamento.' using errcode='22023';end if;
      if f.queued_at>=slot and f.used>=50 then
        raise exception 'Limite de 50 pedidos atingido. Aguarde o próximo ciclo.' using errcode='22023';end if;
      select rtrim(decrypted_secret,'/') into strict target from vault.decrypted_secrets where name='project_url';
      update ml_private.invoice_automation set cycle=gen_random_uuid(),queued_at=now(),started_at=null,finished_at=null,
        used=case when queued_at>=slot then used else 0 end,summary=null
        where (org,account)=(org_id,account_id) returning cycle into ticket;
      perform net.http_post(url:=target||'/functions/v1/mercado-livre-invoices',
        headers:='{"Content-Type":"application/json"}'::jsonb,
        body:=jsonb_build_object('action','automatic','cycle',ticket),timeout_milliseconds:=140000);
    elsif routine='recovery' then
      amount:=ml_private.retry_pending_for(org_id,account_id);
    else
      amount:=ml_private.request_sync_now(org_id,account_id,routine);
    end if;
  end if;
  insert into ml_private.automation_log(org,account,kind,event,total) values(org_id,account_id,routine,command,amount);
  insert into public.organization_audit_log(organization_id,actor_id,action,details)
    values(org_id,auth.uid(),'automation.'||command,jsonb_build_object('account',account_id,'routine',routine));
  return jsonb_build_object('queued',amount);
end $$;
revoke all on function public.automation_action(uuid,uuid,text,text) from public,anon;
grant execute on function public.automation_action(uuid,uuid,text,text) to authenticated;
