alter table public.organizations
  add column if not exists time_zone text not null default 'America/Sao_Paulo';

create schema if not exists reporting_private;
revoke all on schema reporting_private from public,anon,authenticated,service_role;

create table public.organization_notifications(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  dedupe_key text not null check(dedupe_key=btrim(dedupe_key) and dedupe_key<>''),
  kind text not null check(kind in('stock','order','integration','mapping','system')),
  severity text not null default 'info' check(severity in('info','warning','critical')),
  title text not null check(title=btrim(title) and title<>''),
  message text not null check(message=btrim(message) and message<>''),
  action_url text,
  required_module text,
  required_action text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(organization_id,id),
  unique(organization_id,dedupe_key)
);
create table public.organization_notification_states(
  organization_id uuid not null references public.organizations(id) on delete cascade,
  notification_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  read_at timestamptz,
  dismissed_at timestamptz,
  primary key(notification_id,user_id),
  foreign key(organization_id,notification_id) references public.organization_notifications(organization_id,id) on delete cascade
);

create index organization_notifications_feed_idx
  on public.organization_notifications(organization_id,created_at desc,id);
create index organization_notification_states_user_idx
  on public.organization_notification_states(organization_id,user_id,notification_id);
create index order_payments_reporting_idx
  on public.order_payments(organization_id,occurred_at,order_id) where status in('captured','partially_refunded','refunded');
create index order_refunds_reporting_idx on public.order_refunds(organization_id,occurred_at,order_id);
create index orders_reporting_channel_idx on public.orders(organization_id,channel,id);
create index stock_balances_reporting_idx on public.stock_balances(organization_id,variation_id,warehouse_id);
create index webhook_inbox_reporting_idx on public.webhook_inbox(organization_id,received_at,channel,id);

alter table public.organization_notifications enable row level security;
alter table public.organization_notification_states enable row level security;
revoke all on public.organization_notifications,public.organization_notification_states from public,anon,authenticated;
grant select on public.organization_notifications,public.organization_notification_states to authenticated;
grant select,insert,update,delete on public.organization_notifications,public.organization_notification_states to service_role;

create policy notification_read on public.organization_notifications for select to authenticated using(
  exists(select from public.organization_members m where m.organization_id=organization_notifications.organization_id
    and m.user_id=(select auth.uid()))
  and (required_module is null or public.has_permission(required_module,coalesce(required_action,'read'),organization_id))
);
create policy notification_state_read on public.organization_notification_states for select to authenticated using(
  user_id=(select auth.uid()) and exists(select from public.organization_members m
    where m.organization_id=organization_notification_states.organization_id and m.user_id=(select auth.uid()))
);

create function reporting_private.bounds(org uuid,start_date date,end_date date)
returns table(start_at timestamptz,end_at timestamptz,time_zone text)
language plpgsql stable set search_path='' as $$
declare zone text;
begin
  if start_date is null or end_date is null or end_date<=start_date or end_date-start_date>366 then
    raise exception 'Período inválido' using errcode='22023';
  end if;
  select o.time_zone into strict zone from public.organizations o where o.id=org;
  begin perform pg_catalog.now() at time zone zone;
  exception when invalid_parameter_value then raise exception 'Fuso horário inválido' using errcode='22023'; end;
  return query select start_date::timestamp at time zone zone,end_date::timestamp at time zone zone,zone;
end$$;

create function reporting_private.require_read(org uuid,module_name text default 'reports') returns void
language plpgsql stable set search_path='' as $$begin
  if not public.has_permission(module_name,'read',org) then
    raise exception 'Sem permissão para consultar relatórios' using errcode='42501';
  end if;
end$$;

create function public.report_sales(org_id uuid,period_start date,period_end date,channel_filter text default null,
  page_limit integer default 100,page_offset integer default 0)
returns table(period_date date,channel text,currency text,orders bigint,units bigint,gross_revenue_minor bigint,
  refunds_minor bigint,net_revenue_minor bigint,fees_minor bigint,freight_minor bigint,total_count bigint)
language plpgsql stable security definer set search_path='' as $$
declare b record;
begin
  perform reporting_private.require_read(org_id);
  select * into b from reporting_private.bounds(org_id,period_start,period_end);
  if page_limit not between 1 and 500 or page_offset not between 0 and 100000 then
    raise exception 'Paginação inválida' using errcode='22023'; end if;
  return query with payment_orders as(
    select o.id,o.channel,p.currency,min(p.occurred_at) captured_at,sum(p.amount_minor)::bigint gross,
      o.fee_minor,o.freight_minor
    from public.order_payments p join public.orders o on (o.organization_id,o.id)=(p.organization_id,p.order_id)
    where p.organization_id=org_id and p.status in('captured','partially_refunded','refunded')
      and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
    group by o.id,o.channel,p.currency,o.fee_minor,o.freight_minor
  ), captured as(
    select (p.captured_at at time zone b.time_zone)::date as local_date,p.channel,p.currency,
      count(*)::bigint order_count,sum(p.gross)::bigint gross,sum(p.fee_minor)::bigint fees,sum(p.freight_minor)::bigint freight
    from payment_orders p where p.captured_at>=b.start_at and p.captured_at<b.end_at group by 1,p.channel,p.currency
  ), returned as(
    select (r.occurred_at at time zone b.time_zone)::date as local_date,o.channel,r.currency,sum(r.amount_minor)::bigint refunded
    from public.order_refunds r join public.orders o on (o.organization_id,o.id)=(r.organization_id,r.order_id)
    where r.organization_id=org_id and r.occurred_at>=b.start_at and r.occurred_at<b.end_at
      and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
    group by 1,o.channel,r.currency
  ), rows as(
    select coalesce(c.local_date,r.local_date) as local_date,coalesce(c.channel,r.channel) channel,coalesce(c.currency,r.currency) currency,
      coalesce(c.order_count,0)::bigint order_count,
      coalesce((select sum(i.quantity)::bigint from public.order_items i join payment_orders po on po.id=i.order_id
        where po.channel=coalesce(c.channel,r.channel) and po.currency=coalesce(c.currency,r.currency)
          and (po.captured_at at time zone b.time_zone)::date=coalesce(c.local_date,r.local_date)),0)::bigint units,
      coalesce(c.gross,0)::bigint gross,coalesce(r.refunded,0)::bigint refunded,
      coalesce(c.fees,0)::bigint fees,coalesce(c.freight,0)::bigint freight
    from captured c full join returned r using(local_date,channel,currency)
  )
  select x.local_date,x.channel,x.currency,x.order_count,x.units,x.gross,x.refunded,x.gross-x.refunded,x.fees,x.freight,
    count(*) over() from rows x order by x.local_date desc,x.channel,x.currency limit page_limit offset page_offset;
end$$;

create function public.report_profitability(org_id uuid,period_start date,period_end date,channel_filter text default null,
  page_limit integer default 100,page_offset integer default 0)
returns table(period_date date,channel text,currency text,captured_revenue_minor bigint,refunds_minor bigint,
  captured_cost_minor bigint,profit_minor bigint,margin_percent numeric,total_count bigint)
language plpgsql stable security definer set search_path='' as $$
declare b record;
begin
  perform reporting_private.require_read(org_id); select * into b from reporting_private.bounds(org_id,period_start,period_end);
  if page_limit not between 1 and 500 or page_offset not between 0 and 100000 then raise exception 'Paginação inválida' using errcode='22023'; end if;
  return query with payment_orders as(
    select o.id,o.channel,p.currency,min(p.occurred_at) captured_at,sum(p.amount_minor)::bigint revenue,
      (select coalesce(sum(i.cost_snapshot_minor*i.quantity),0)::bigint from public.order_items i where i.order_id=o.id) cost
    from public.order_payments p join public.orders o on (o.organization_id,o.id)=(p.organization_id,p.order_id)
    where p.organization_id=org_id and p.status in('captured','partially_refunded','refunded')
      and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
    group by o.id,o.channel,p.currency
  ), paid as(
    select (p.captured_at at time zone b.time_zone)::date as local_date,p.channel,p.currency,
      sum(p.revenue)::bigint revenue,sum(p.cost)::bigint cost from payment_orders p
    where p.captured_at>=b.start_at and p.captured_at<b.end_at group by 1,p.channel,p.currency
  ), refunds as(
    select (r.occurred_at at time zone b.time_zone)::date as local_date,o.channel,r.currency,sum(r.amount_minor)::bigint amount
    from public.order_refunds r join public.orders o on (o.organization_id,o.id)=(r.organization_id,r.order_id)
    where r.organization_id=org_id and r.occurred_at>=b.start_at and r.occurred_at<b.end_at
      and (channel_filter is null or channel_filter='' or o.channel=channel_filter) group by 1,o.channel,r.currency
  ), rows as(select coalesce(p.local_date,r.local_date) as local_date,coalesce(p.channel,r.channel) channel,coalesce(p.currency,r.currency) currency,
    coalesce(p.revenue,0)::bigint revenue,coalesce(r.amount,0)::bigint refunded,coalesce(p.cost,0)::bigint cost from paid p full join refunds r using(local_date,channel,currency))
  select x.local_date,x.channel,x.currency,x.revenue,x.refunded,x.cost,x.revenue-x.refunded-x.cost,
    case when x.revenue-x.refunded=0 then 0 else round((x.revenue-x.refunded-x.cost)*100.0/(x.revenue-x.refunded),2) end,
    count(*) over() from rows x order by x.local_date desc,x.channel,x.currency limit page_limit offset page_offset;
end$$;

create function public.report_inventory(org_id uuid,period_start date,period_end date,channel_filter text default null,
  page_limit integer default 100,page_offset integer default 0)
returns table(sku text,product text,warehouse text,sellable_quantity bigint,damaged_quantity bigint,incoming_quantity bigint,
  average_cost_minor bigint,stock_value_minor bigint,damaged_value_minor bigint,minimum_stock integer,replenishment_quantity bigint,total_count bigint)
language plpgsql stable security definer set search_path='' as $$
begin
  perform reporting_private.require_read(org_id); perform reporting_private.bounds(org_id,period_start,period_end);
  if page_limit not between 1 and 500 or page_offset not between 0 and 100000 then raise exception 'Paginação inválida' using errcode='22023'; end if;
  return query select v.sku,p.name,w.name,b.sellable_physical::bigint,b.damaged::bigint,b.incoming::bigint,
    round(b.average_cost_minor)::bigint,round(b.sellable_physical*b.average_cost_minor)::bigint,
    round(b.damaged*b.average_cost_minor)::bigint,v.minimum_stock,
    greatest(v.reorder_point-b.available,0)::bigint,count(*) over()
  from public.stock_balances b join public.variations v on (v.organization_id,v.id)=(b.organization_id,b.variation_id)
  join public.products p on (p.organization_id,p.id)=(v.organization_id,v.product_id)
  join public.warehouses w on (w.organization_id,w.id)=(b.organization_id,b.warehouse_id)
  where b.organization_id=org_id order by v.sku,w.name limit page_limit offset page_offset;
end$$;

create function public.report_sync_health(org_id uuid,period_start date,period_end date,channel_filter text default null,
  page_limit integer default 100,page_offset integer default 0)
returns table(channel text,connection_status text,job_status text,jobs bigint,last_event_at timestamptz,total_count bigint)
language plpgsql stable security definer set search_path='' as $$
declare b record;
begin
  perform reporting_private.require_read(org_id); select * into b from reporting_private.bounds(org_id,period_start,period_end);
  if page_limit not between 1 and 500 or page_offset not between 0 and 100000 then raise exception 'Paginação inválida' using errcode='22023'; end if;
  return query with rows as(select a.channel,a.status connection_status,coalesce(j.status,'sem_fila') job_status,
    count(j.id)::bigint jobs,max(i.received_at) last_event_at
    from public.marketplace_accounts a left join public.webhook_inbox i on (i.organization_id,i.channel,i.account_id)=(a.organization_id,a.channel,a.id)
      and i.received_at>=b.start_at and i.received_at<b.end_at left join public.sync_jobs j on j.event_id=i.id
    where a.organization_id=org_id and (channel_filter is null or channel_filter='' or a.channel=channel_filter)
    group by a.channel,a.status,coalesce(j.status,'sem_fila'))
  select r.channel,r.connection_status,r.job_status,r.jobs,r.last_event_at,count(*) over() from rows r
  order by r.channel,r.job_status limit page_limit offset page_offset;
end$$;

create function public.dashboard_kpis(org_id uuid,period_start date,period_end date,channel_filter text default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare b record; result jsonb; order_count bigint; unit_count bigint; gross bigint; refunded bigint;
  fees bigint; freight bigint; captured_cost bigint; currency_label text;
begin
  perform reporting_private.require_read(org_id,'dashboard'); select * into b from reporting_private.bounds(org_id,period_start,period_end);
  with paid_orders as(
    select o.id,o.channel,p.currency,min(p.occurred_at) captured_at,sum(p.amount_minor)::bigint revenue,
      o.fee_minor,o.freight_minor,(select coalesce(sum(i.quantity),0) from public.order_items i where i.order_id=o.id)::bigint units,
      (select coalesce(sum(i.cost_snapshot_minor*i.quantity),0) from public.order_items i where i.order_id=o.id)::bigint cost
    from public.order_payments p join public.orders o on (o.organization_id,o.id)=(p.organization_id,p.order_id)
    where p.organization_id=org_id and p.status in('captured','partially_refunded','refunded')
      and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
    group by o.id,o.channel,p.currency,o.fee_minor,o.freight_minor
  ) select count(*),coalesce(sum(units),0),coalesce(sum(revenue),0),coalesce(sum(fee_minor),0),
      coalesce(sum(freight_minor),0),coalesce(sum(cost),0),case when count(distinct currency)=1 then min(currency) else 'MÚLTIPLAS' end
    into order_count,unit_count,gross,fees,freight,captured_cost,currency_label
    from paid_orders where captured_at>=b.start_at and captured_at<b.end_at;
  select coalesce(sum(r.amount_minor),0) into refunded from public.order_refunds r join public.orders ro on ro.id=r.order_id
    where r.organization_id=org_id and r.occurred_at>=b.start_at and r.occurred_at<b.end_at
      and (channel_filter is null or channel_filter='' or ro.channel=channel_filter);
  select jsonb_build_object(
    'orders',order_count,'units',unit_count,'gross_revenue_minor',gross,'refunds_minor',refunded,
    'fees_minor',fees,'freight_minor',freight,
    'stock_value_minor',coalesce((select round(sum(s.sellable_physical*s.average_cost_minor)) from public.stock_balances s where s.organization_id=org_id),0),
    'low_stock',coalesce((select count(*) from public.variations v left join lateral(select coalesce(sum(s.available),0) available from public.stock_balances s where s.organization_id=v.organization_id and s.variation_id=v.id)x on true where v.organization_id=org_id and x.available<=v.reorder_point),0),
    'out_of_stock',coalesce((select count(*) from public.variations v left join lateral(select coalesce(sum(s.available),0) available from public.stock_balances s where s.organization_id=v.organization_id and s.variation_id=v.id)x on true where v.organization_id=org_id and x.available<=0),0),
    'listings',coalesce((select count(*) from public.listings l where l.organization_id=org_id),0),
    'unmapped',coalesce((select count(*) from public.listing_variations lv where lv.organization_id=org_id and not exists(select from public.listing_mappings lm where (lm.organization_id,lm.channel,lm.account_id,lm.external_listing_id,lm.external_variation_id)=(lv.organization_id,lv.channel,lv.account_id,lv.external_listing_id,lv.external_variation_id))),0),
    'integration_issues',coalesce((select count(*) from public.marketplace_accounts a where a.organization_id=org_id and a.status in('expired','error')),0),
    'top_products',coalesce((select jsonb_agg(jsonb_build_object('label',ranked.title,'units',ranked.units) order by ranked.units desc,ranked.title)
      from (select i.title,sum(i.quantity)::bigint units from public.order_items i join public.orders o on o.id=i.order_id
        where o.organization_id=org_id and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
          and exists(select from public.order_payments p where p.order_id=o.id and p.status in('captured','partially_refunded','refunded')
            and p.occurred_at>=b.start_at and p.occurred_at<b.end_at)
        group by i.title order by units desc,i.title limit 5) ranked),'[]'::jsonb),
    'top_channels',coalesce((select jsonb_agg(jsonb_build_object('label',ranked.channel,'revenue_minor',ranked.revenue) order by ranked.revenue desc,ranked.channel)
      from (select o.channel,sum(p.amount_minor)::bigint revenue from public.order_payments p join public.orders o on o.id=p.order_id
        where p.organization_id=org_id and p.status in('captured','partially_refunded','refunded')
          and p.occurred_at>=b.start_at and p.occurred_at<b.end_at
          and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
        group by o.channel order by revenue desc,o.channel) ranked),'[]'::jsonb),
    'currency',coalesce(currency_label,'BRL')) into result;
  return result || jsonb_build_object('net_revenue_minor',gross-refunded,'profit_minor',gross-refunded-captured_cost);
end$$;

create function public.list_notifications(org_id uuid,page_limit integer default 50,page_offset integer default 0)
returns table(id uuid,kind text,severity text,title text,message text,action_url text,created_at timestamptz,read_at timestamptz,dismissed_at timestamptz,total_count bigint)
language plpgsql stable security definer set search_path='' as $$begin
  if not public.has_permission('dashboard','read',org_id) then raise exception 'Sem permissão' using errcode='42501'; end if;
  if page_limit not between 1 and 100 or page_offset not between 0 and 100000 then raise exception 'Paginação inválida' using errcode='22023'; end if;
  return query select n.id,n.kind,n.severity,n.title,n.message,n.action_url,n.created_at,s.read_at,s.dismissed_at,count(*) over()
  from public.organization_notifications n left join public.organization_notification_states s on s.notification_id=n.id and s.user_id=auth.uid()
  where n.organization_id=org_id and s.dismissed_at is null
    and (n.required_module is null or public.has_permission(n.required_module,coalesce(n.required_action,'read'),org_id))
  order by n.created_at desc,n.id limit page_limit offset page_offset;
end$$;

create function public.set_notification_state(org_id uuid,notification uuid,state text)
returns void language plpgsql security definer set search_path='' as $$begin
  if state not in('read','unread','dismissed') or not public.has_permission('dashboard','read',org_id)
    or not exists(select from public.organization_notifications n where n.organization_id=org_id and n.id=notification
      and (n.required_module is null or public.has_permission(n.required_module,coalesce(n.required_action,'read'),org_id))) then
    raise exception 'Estado de notificação inválido' using errcode='42501'; end if;
  insert into public.organization_notification_states(organization_id,notification_id,user_id,read_at,dismissed_at)
  values(org_id,notification,auth.uid(),case when state='read' then now() end,case when state='dismissed' then now() end)
  on conflict(notification_id,user_id) do update set
    read_at=case when state='unread' then null when state='read' then now() else organization_notification_states.read_at end,
    dismissed_at=case when state='dismissed' then now() else null end;
end$$;

do $$declare signature text; begin
  foreach signature in array array[
    'report_sales(uuid,date,date,text,integer,integer)','report_profitability(uuid,date,date,text,integer,integer)',
    'report_inventory(uuid,date,date,text,integer,integer)','report_sync_health(uuid,date,date,text,integer,integer)',
    'dashboard_kpis(uuid,date,date,text)','list_notifications(uuid,integer,integer)','set_notification_state(uuid,uuid,text)'
  ] loop execute format('revoke all on function public.%s from public,anon,authenticated,service_role',signature);
    execute format('grant execute on function public.%s to authenticated,service_role',signature); end loop;
end$$;
