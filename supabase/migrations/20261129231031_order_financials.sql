alter type public.order_status add value if not exists 'confirmed';
alter type public.order_status add value if not exists 'delivered';
alter type public.order_status add value if not exists 'review_required';

create type public.payment_status as enum
  ('pending','authorized','captured','cancelled','failed','partially_refunded','refunded');
create type public.shipment_status as enum
  ('pending','ready','shipped','delivered','delayed','failed','returned');
create type public.return_status as enum
  ('requested','authorized','in_transit','received','inspected','accepted','rejected');

create schema order_private;
revoke all on schema order_private from public,anon,authenticated,service_role;

create table public.customers(
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id) on delete cascade,
  channel text not null check(btrim(channel)<>''), external_customer_id text not null check(btrim(external_customer_id)<>''),
  name text not null check(btrim(name)<>''), email text, phone text, created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(), unique(organization_id,id), unique(organization_id,channel,external_customer_id)
);
create table public.customer_addresses(
  id uuid primary key default gen_random_uuid(), organization_id uuid not null, customer_id uuid not null,
  label text not null default 'Entrega' check(btrim(label)<>''), line1 text not null check(btrim(line1)<>''), line2 text,
  city text not null check(btrim(city)<>''), region text, postal_code text,
  country_code text not null check(country_code~'^[A-Z]{2}$'), created_at timestamptz not null default now(),
  unique(organization_id,id), foreign key(organization_id,customer_id) references public.customers(organization_id,id) on delete cascade
);

alter table public.orders add column customer_id uuid, add column marketplace_account_id uuid,
  add column currency text not null default 'BRL' check(currency~'^[A-Z]{3}$'),
  add column subtotal_minor bigint not null default 0 check(subtotal_minor>=0),
  add column discount_minor bigint not null default 0 check(discount_minor>=0),
  add column fee_minor bigint not null default 0 check(fee_minor>=0),
  add column freight_minor bigint not null default 0 check(freight_minor>=0),
  add column tax_minor bigint not null default 0 check(tax_minor>=0),
  add column total_minor bigint not null default 0 check(total_minor>=0),
  add column external_version bigint not null default 0 check(external_version>=0), add column last_event_at timestamptz,
  add column inventory_state text not null default 'none' check(inventory_state in('none','reserved','captured','released')),
  add column updated_at timestamptz not null default now(),
  add foreign key(organization_id,customer_id) references public.customers(organization_id,id),
  add foreign key(organization_id,channel,marketplace_account_id) references public.marketplace_accounts(organization_id,channel,id);

alter table public.order_items add column sku_snapshot text not null default '', add column title text not null default '',
  add column unit_price_minor bigint not null default 0 check(unit_price_minor>=0),
  add column discount_minor bigint not null default 0 check(discount_minor>=0),
  add column fee_minor bigint not null default 0 check(fee_minor>=0),
  add column freight_minor bigint not null default 0 check(freight_minor>=0),
  add column tax_minor bigint not null default 0 check(tax_minor>=0),
  add column total_minor bigint not null default 0 check(total_minor>=0),
  add column cost_snapshot_minor bigint check(cost_snapshot_minor>=0),
  add column currency text not null default 'BRL' check(currency~'^[A-Z]{3}$');

create table public.order_payments(
  id uuid primary key default gen_random_uuid(), organization_id uuid not null, order_id uuid not null,
  provider text not null check(btrim(provider)<>''), external_payment_id text not null check(btrim(external_payment_id)<>''),
  status public.payment_status not null, amount_minor bigint not null check(amount_minor>=0),
  refunded_minor bigint not null default 0 check(refunded_minor>=0 and refunded_minor<=amount_minor),
  currency text not null check(currency~'^[A-Z]{3}$'), external_version bigint not null check(external_version>0),
  occurred_at timestamptz not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(organization_id,id), unique(organization_id,provider,external_payment_id),
  foreign key(organization_id,order_id) references public.orders(organization_id,id) on delete cascade
);
create table public.order_shipments(
  id uuid primary key default gen_random_uuid(), organization_id uuid not null, order_id uuid not null,
  external_shipment_id text not null check(btrim(external_shipment_id)<>''), status public.shipment_status not null,
  carrier text, tracking_code text, external_version bigint not null check(external_version>0), occurred_at timestamptz not null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(organization_id,id), unique(organization_id,external_shipment_id),
  foreign key(organization_id,order_id) references public.orders(organization_id,id) on delete cascade
);
create table public.order_returns(
  id uuid primary key default gen_random_uuid(), organization_id uuid not null, order_id uuid not null,
  external_return_id text not null check(btrim(external_return_id)<>''), status public.return_status not null,
  external_version bigint not null check(external_version>0), occurred_at timestamptz not null, stock_restored_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(organization_id,id), unique(organization_id,external_return_id),
  foreign key(organization_id,order_id) references public.orders(organization_id,id) on delete cascade
);
create table public.order_return_items(
  organization_id uuid not null, return_id uuid not null, variation_id uuid not null, warehouse_id uuid not null,
  quantity integer not null check(quantity>0), reason text, primary key(return_id,variation_id,warehouse_id),
  foreign key(organization_id,return_id) references public.order_returns(organization_id,id) on delete cascade,
  foreign key(organization_id,variation_id) references public.variations(organization_id,id),
  foreign key(organization_id,warehouse_id) references public.warehouses(organization_id,id)
);
create table public.order_refunds(
  id uuid primary key default gen_random_uuid(), organization_id uuid not null, order_id uuid not null, payment_id uuid not null,
  external_refund_id text not null check(btrim(external_refund_id)<>''), amount_minor bigint not null check(amount_minor>0),
  currency text not null check(currency~'^[A-Z]{3}$'), occurred_at timestamptz not null, created_at timestamptz not null default now(),
  unique(organization_id,id), unique(organization_id,payment_id,external_refund_id),
  foreign key(organization_id,order_id) references public.orders(organization_id,id) on delete cascade,
  foreign key(organization_id,payment_id) references public.order_payments(organization_id,id) on delete cascade
);
create table public.order_notes(
  id uuid primary key default gen_random_uuid(), organization_id uuid not null, order_id uuid not null,
  body text not null check(btrim(body)<>'' and length(body)<=2000), actor_id uuid not null references auth.users(id),
  created_at timestamptz not null default now(), unique(organization_id,id),
  foreign key(organization_id,order_id) references public.orders(organization_id,id) on delete cascade
);
create table public.order_ingestion_events(
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check(kind in('order','payment','return')), external_event_id text not null check(btrim(external_event_id)<>''),
  order_id uuid not null, external_version bigint not null check(external_version>0), occurred_at timestamptz not null,
  status text not null, payload jsonb not null check(jsonb_typeof(payload)='object' and pg_column_size(payload)<=262144),
  accepted boolean not null default true, created_at timestamptz not null default now(),
  primary key(organization_id,kind,external_event_id),
  foreign key(organization_id,order_id) references public.orders(organization_id,id) on delete cascade
);

create index customers_org_name on public.customers(organization_id,name,id);
create index orders_org_created on public.orders(organization_id,created_at desc,id);
create index order_items_org_sku on public.order_items(organization_id,sku_snapshot,order_id);
create index order_payments_order_time on public.order_payments(organization_id,order_id,occurred_at,id);
create index order_shipments_order_time on public.order_shipments(organization_id,order_id,occurred_at,id);
create index order_returns_order_time on public.order_returns(organization_id,order_id,occurred_at,id);
create index order_refunds_order_time on public.order_refunds(organization_id,order_id,occurred_at,id);
create index order_notes_order_time on public.order_notes(organization_id,order_id,created_at,id);

do $$declare relation_name text; begin
  foreach relation_name in array array['customers','customer_addresses','order_payments','order_shipments','order_returns',
    'order_return_items','order_refunds','order_notes','order_ingestion_events'] loop
    execute format('alter table public.%I enable row level security',relation_name);
    execute format('revoke all on public.%I from public,anon,authenticated,service_role',relation_name);
    execute format('grant select,insert,update,delete on public.%I to service_role',relation_name);
    execute format('grant select on public.%I to authenticated',relation_name);
    execute format('create policy tenant_read on public.%I for select to authenticated using
      (organization_id in(select organization_id from public.organization_members))',relation_name);
  end loop;
end $$;

set check_function_bodies=off;
create function public.record_payment_event(payload jsonb) returns uuid
language plpgsql security definer set search_path='' as $$declare org uuid; event_key text; event_version bigint;
 event_time timestamptz; target public.payment_status; ordered uuid; payment public.order_payments;
 prior public.order_ingestion_events; refund jsonb; refund_amount bigint; begin
  org:=(payload->>'organization_id')::uuid; event_key:=nullif(btrim(payload->>'event_id'),'');
  event_version:=(payload->>'version')::bigint; event_time:=(payload->>'occurred_at')::timestamptz;
  target:=(payload->>'status')::public.payment_status; refund:=payload->'refund';
  perform order_private.require_write(org);
  if jsonb_typeof(payload)<>'object' or pg_column_size(payload)>262144 or event_key is null or event_version<=0
    or event_time is null or not order_private.valid_currency(payload->>'currency') then
    raise exception 'Evento de pagamento inválido' using errcode='22023'; end if;
  select id into ordered from public.orders where organization_id=org and channel=payload->>'channel'
    and external_order_id=payload->>'external_order_id' for update;
  if ordered is null then raise exception 'Pedido não encontrado' using errcode='23503'; end if;
  select * into prior from public.order_ingestion_events where organization_id=org and kind='payment' and external_event_id=event_key;
  if found then
    if prior.payload is distinct from payload then raise exception 'Evento repetido com dados diferentes' using errcode='22023'; end if;
    select * into payment from public.order_payments where organization_id=org and provider=payload->>'provider'
      and external_payment_id=payload->>'external_payment_id'; return payment.id;
  end if;
  select * into payment from public.order_payments where organization_id=org and provider=payload->>'provider'
    and external_payment_id=payload->>'external_payment_id' for update;
  if payment.id is null then
    if target<>'pending' then raise exception 'Pagamento deve iniciar pendente' using errcode='22023'; end if;
    insert into public.order_payments(organization_id,order_id,provider,external_payment_id,status,amount_minor,currency,
      external_version,occurred_at) values(org,ordered,payload->>'provider',payload->>'external_payment_id',target,
      (payload->>'amount_minor')::bigint,payload->>'currency',event_version,event_time) returning * into payment;
  else
    if payment.order_id<>ordered or payment.currency<>payload->>'currency' or payment.amount_minor<>(payload->>'amount_minor')::bigint then
      raise exception 'Pagamento não pertence ao pedido' using errcode='23503'; end if;
    if event_version<=payment.external_version or event_time<payment.occurred_at
      or not order_private.payment_transition_allowed(payment.status,target) then
      insert into public.order_ingestion_events values(org,'payment',event_key,ordered,event_version,event_time,target::text,payload,false,default);
      update public.orders set status='review_required'::public.order_status,updated_at=now() where id=ordered; return payment.id;
    end if;
    if refund is not null then
      refund_amount:=(refund->>'amount_minor')::bigint;
      if refund_amount<=0 or nullif(btrim(refund->>'external_refund_id'),'') is null
        or payment.refunded_minor+refund_amount>payment.amount_minor then
        raise exception 'Valor de reembolso inválido' using errcode='23514'; end if;
      insert into public.order_refunds(organization_id,order_id,payment_id,external_refund_id,amount_minor,currency,occurred_at)
      values(org,ordered,payment.id,refund->>'external_refund_id',refund_amount,payment.currency,event_time);
      payment.refunded_minor:=payment.refunded_minor+refund_amount;
    end if;
    update public.order_payments set status=target,refunded_minor=payment.refunded_minor,external_version=event_version,
      occurred_at=event_time,updated_at=now() where id=payment.id returning * into payment;
  end if;
  if target='captured' then
    if (select status::text from public.orders where id=ordered) not in('confirmed','paid') then
      update public.orders set status='review_required'::public.order_status,updated_at=now() where id=ordered;
    else
      perform order_private.stock_transition(org,ordered,'capture');
      update public.orders set status='paid'::public.order_status,updated_at=now() where id=ordered;
      update public.order_items i set cost_snapshot_minor=order_private.variation_cost(org,i.variation_id,i.warehouse_id)
        where i.order_id=ordered and i.cost_snapshot_minor is null;
    end if;
  end if;
  insert into public.order_ingestion_events values(org,'payment',event_key,ordered,event_version,event_time,target::text,payload,true,default);
  return payment.id;
end $$;

create function public.record_return_event(payload jsonb) returns uuid
language plpgsql security definer set search_path='' as $$declare org uuid; event_key text; event_version bigint;
 event_time timestamptz; target public.return_status; ordered uuid; order_state text; returned public.order_returns;
 prior public.order_ingestion_events; item public.order_return_items; raw_item jsonb; movement uuid; begin
  org:=(payload->>'organization_id')::uuid; event_key:=nullif(btrim(payload->>'event_id'),'');
  event_version:=(payload->>'version')::bigint; event_time:=(payload->>'occurred_at')::timestamptz;
  target:=(payload->>'status')::public.return_status; perform order_private.require_write(org);
  if jsonb_typeof(payload)<>'object' or pg_column_size(payload)>262144 or event_key is null or event_version<=0
    or event_time is null or jsonb_typeof(payload->'items')<>'array' or jsonb_array_length(payload->'items') not between 1 and 200 then
    raise exception 'Evento de devolução inválido' using errcode='22023'; end if;
  select id,status::text into ordered,order_state from public.orders where organization_id=org and channel=payload->>'channel'
    and external_order_id=payload->>'external_order_id' for update;
  if ordered is null then raise exception 'Pedido não encontrado' using errcode='23503'; end if;
  select * into prior from public.order_ingestion_events where organization_id=org and kind='return' and external_event_id=event_key;
  if found then
    if prior.payload is distinct from payload then raise exception 'Evento repetido com dados diferentes' using errcode='22023'; end if;
    select * into returned from public.order_returns where organization_id=org and external_return_id=payload->>'external_return_id';
    return returned.id;
  end if;
  select * into returned from public.order_returns where organization_id=org and external_return_id=payload->>'external_return_id' for update;
  if returned.id is null then
    if target<>'requested' or order_state not in('shipped','delivered','cancelled') then
      insert into public.order_ingestion_events values(org,'return',event_key,ordered,event_version,event_time,target::text,payload,false,default);
      update public.orders set status='review_required'::public.order_status,updated_at=now() where id=ordered; return null;
    end if;
    insert into public.order_returns(organization_id,order_id,external_return_id,status,external_version,occurred_at)
    values(org,ordered,payload->>'external_return_id',target,event_version,event_time) returning * into returned;
    for raw_item in select value from jsonb_array_elements(payload->'items') loop
      insert into public.order_return_items values(org,returned.id,(raw_item->>'variation_id')::uuid,
        (raw_item->>'warehouse_id')::uuid,(raw_item->>'quantity')::integer,nullif(btrim(raw_item->>'reason'),''));
    end loop;
  else
    if event_version<=returned.external_version or event_time<returned.occurred_at
      or not order_private.return_transition_allowed(returned.status,target) then
      insert into public.order_ingestion_events values(org,'return',event_key,ordered,event_version,event_time,target::text,payload,false,default);
      update public.orders set status='review_required'::public.order_status,updated_at=now() where id=ordered; return returned.id;
    end if;
    update public.order_returns set status=target,external_version=event_version,occurred_at=event_time,updated_at=now()
      where id=returned.id returning * into returned;
  end if;
  if target='accepted' and returned.stock_restored_at is null then
    if not public.has_permission('inventory','adjust',org) then raise exception 'Sem permissão para restaurar estoque' using errcode='42501'; end if;
    for item in select * from public.order_return_items where return_id=returned.id order by variation_id,warehouse_id loop
      select c.movement_id into movement from inventory_private.apply_inventory_command(org,item.variation_id,item.warehouse_id,
        'adjust_in',item.quantity,format('return:%s:%s:%s',returned.id,item.variation_id,item.warehouse_id),auth.uid(),
        'Devolução aceita',null,null)c;
    end loop;
    update public.order_returns set stock_restored_at=event_time where id=returned.id;
  end if;
  insert into public.order_ingestion_events values(org,'return',event_key,ordered,event_version,event_time,target::text,payload,true,default);
  return returned.id;
end $$;
revoke insert,update,delete on public.orders,public.order_items from authenticated;

create function order_private.require_write(org uuid) returns void language plpgsql set search_path='' as $$begin
  if not public.has_permission('orders','write',org) then raise exception 'Sem permissão para alterar pedidos' using errcode='42501'; end if;
end $$;
create function order_private.valid_currency(value text) returns boolean language sql immutable set search_path=''
as $$select value~'^[A-Z]{3}$'$$;
create function order_private.order_transition_allowed(previous text,target text) returns boolean
language sql immutable set search_path='' as $$select previous=target or (previous,target) in(
 ('pending','confirmed'),('pending','cancelled'),('confirmed','paid'),('confirmed','cancelled'),('paid','shipped'),
 ('paid','cancelled'),('shipped','delivered'),('shipped','cancelled'))$$;
create function order_private.payment_transition_allowed(previous public.payment_status,target public.payment_status)
returns boolean language sql immutable set search_path='' as $$select previous=target or (previous,target) in(
 ('pending'::public.payment_status,'authorized'::public.payment_status),('pending'::public.payment_status,'cancelled'::public.payment_status),
 ('pending'::public.payment_status,'failed'::public.payment_status),('authorized'::public.payment_status,'captured'::public.payment_status),
 ('authorized'::public.payment_status,'cancelled'::public.payment_status),('authorized'::public.payment_status,'failed'::public.payment_status),
 ('captured'::public.payment_status,'partially_refunded'::public.payment_status),('captured'::public.payment_status,'refunded'::public.payment_status),
 ('partially_refunded'::public.payment_status,'partially_refunded'::public.payment_status),
 ('partially_refunded'::public.payment_status,'refunded'::public.payment_status))$$;
create function order_private.return_transition_allowed(previous public.return_status,target public.return_status)
returns boolean language sql immutable set search_path='' as $$select previous=target or (previous,target) in(
 ('requested'::public.return_status,'authorized'::public.return_status),('authorized'::public.return_status,'in_transit'::public.return_status),
 ('in_transit'::public.return_status,'received'::public.return_status),('received'::public.return_status,'inspected'::public.return_status),
 ('inspected'::public.return_status,'accepted'::public.return_status),('inspected'::public.return_status,'rejected'::public.return_status))$$;
create function order_private.shipment_transition_allowed(previous public.shipment_status,target public.shipment_status)
returns boolean language sql immutable set search_path='' as $$select previous=target or (previous,target) in(
 ('pending'::public.shipment_status,'ready'::public.shipment_status),('ready'::public.shipment_status,'shipped'::public.shipment_status),
 ('shipped'::public.shipment_status,'delivered'::public.shipment_status),('pending'::public.shipment_status,'delayed'::public.shipment_status),
 ('ready'::public.shipment_status,'delayed'::public.shipment_status),('shipped'::public.shipment_status,'delayed'::public.shipment_status),
 ('pending'::public.shipment_status,'failed'::public.shipment_status),('ready'::public.shipment_status,'failed'::public.shipment_status),
 ('shipped'::public.shipment_status,'failed'::public.shipment_status),('shipped'::public.shipment_status,'returned'::public.shipment_status),
 ('delivered'::public.shipment_status,'returned'::public.shipment_status))$$;

create function order_private.variation_cost(org uuid,sku_id uuid,location uuid) returns bigint
language sql stable set search_path='' as $$with recursive expanded(variation_id,multiplier) as(
 select sku_id,1::bigint union all select k.component_id,e.multiplier*k.quantity
 from expanded e join public.kit_components k on k.organization_id=org and k.kit_id=e.variation_id), leaves as(
 select e.variation_id,e.multiplier from expanded e where not exists(select from public.kit_components k
 where k.organization_id=org and k.kit_id=e.variation_id))
select coalesce(round(sum(l.multiplier*coalesce(b.average_cost_minor,0))),0)::bigint from leaves l
left join public.stock_balances b on (b.organization_id,b.variation_id,b.warehouse_id)=(org,l.variation_id,location)$$;

create function order_private.stock_transition(org uuid,ordered uuid,operation text) returns void
language plpgsql set search_path='' as $$declare current_state text; allocation public.order_inventory_allocations;
 movement uuid; required_action text; begin
  select inventory_state into strict current_state from public.orders where organization_id=org and id=ordered for update;
  if operation='reserve' and current_state='reserved' or operation='capture' and current_state='captured'
    or operation='release' and current_state='released' then return; end if;
  if operation='reserve' and current_state<>'none' or operation in('capture','release') and current_state<>'reserved' then
    raise exception 'Transição de estoque do pedido inválida' using errcode='23514'; end if;
  required_action:=inventory_private.inventory_action(operation);
  if required_action is null or not public.has_permission('inventory',required_action,org) then
    raise exception 'Sem permissão para movimentar estoque' using errcode='42501'; end if;
  perform inventory_private.ensure_order_allocations(org,ordered);
  for allocation in select * from public.order_inventory_allocations where order_id=ordered order by variation_id,warehouse_id loop
    select c.movement_id into movement from inventory_private.apply_inventory_command(org,allocation.variation_id,
      allocation.warehouse_id,operation,allocation.quantity,format('order:%s:%s:%s:%s',ordered,operation,
      allocation.variation_id,allocation.warehouse_id),auth.uid(),null,null,
      case when operation in('capture','release') then allocation.reservation_id end)c;
    if operation='reserve' then
      update public.order_inventory_allocations set reservation_id=movement where order_id=ordered
        and variation_id=allocation.variation_id and warehouse_id=allocation.warehouse_id;
      update public.order_items set reservation_id=movement where order_id=ordered and variation_id=allocation.variation_id
        and warehouse_id=allocation.warehouse_id;
    end if;
  end loop;
  update public.orders set inventory_state=case operation when 'reserve' then 'reserved' when 'capture' then 'captured' else 'released' end
    where id=ordered;
end $$;

create function order_private.protect_cost() returns trigger language plpgsql set search_path='' as $$begin
 if old.cost_snapshot_minor is not null and new.cost_snapshot_minor is distinct from old.cost_snapshot_minor then
   raise exception 'Custo capturado é imutável' using errcode='23514'; end if; return new; end$$;
create trigger protect_order_item_cost before update of cost_snapshot_minor on public.order_items
for each row execute function order_private.protect_cost();

create function public.ingest_order_snapshot(payload jsonb) returns uuid
language plpgsql security definer set search_path='' as $$declare org uuid; event_key text; event_version bigint;
 event_time timestamptz; channel_name text; external_id text; target text; money_currency text; ordered uuid;
 previous text; prior public.order_ingestion_events; customer_payload jsonb; customer_key text; customer_ref uuid;
 address_payload jsonb; line jsonb; totals jsonb; shipment jsonb; shipment_row public.order_shipments; account_ref uuid; begin
  if jsonb_typeof(payload) is distinct from 'object' or pg_column_size(payload)>262144 then
    raise exception 'Snapshot de pedido inválido' using errcode='22023'; end if;
  org:=(payload->>'organization_id')::uuid; event_key:=nullif(btrim(payload->>'event_id'),'');
  event_version:=(payload->>'version')::bigint; event_time:=(payload->>'occurred_at')::timestamptz;
  channel_name:=nullif(btrim(payload->>'channel'),''); external_id:=nullif(btrim(payload->>'external_order_id'),'');
  target:=payload->>'status'; money_currency:=payload->>'currency'; totals:=payload->'totals';
  account_ref:=nullif(payload->>'marketplace_account_id','')::uuid;
  perform order_private.require_write(org);
  if event_key is null or event_version<=0 or event_time is null or channel_name is null or external_id is null
    or target not in('pending','confirmed','paid','shipped','delivered','cancelled')
    or not order_private.valid_currency(money_currency) or jsonb_typeof(totals) is distinct from 'object'
    or jsonb_typeof(payload->'items') is distinct from 'array' or jsonb_array_length(payload->'items') not between 1 and 200 then
    raise exception 'Snapshot de pedido inválido' using errcode='22023'; end if;
  if (totals->>'subtotal_minor')::bigint-(totals->>'discount_minor')::bigint+(totals->>'fee_minor')::bigint
    +(totals->>'freight_minor')::bigint+(totals->>'tax_minor')::bigint<>(totals->>'total_minor')::bigint then
    raise exception 'Totais do pedido inválidos' using errcode='23514'; end if;
  select e.* into prior from public.order_ingestion_events e where e.organization_id=org and e.kind='order'
    and e.external_event_id=event_key;
  if found then
    if prior.payload is distinct from payload then raise exception 'Evento repetido com dados diferentes' using errcode='22023'; end if;
    return prior.order_id;
  end if;
  select o.id,o.status::text into ordered,previous from public.orders o where o.organization_id=org
    and o.channel=channel_name and o.external_order_id=external_id for update;
  if ordered is not null and (event_version<=(select external_version from public.orders where id=ordered)
      or event_time<(select last_event_at from public.orders where id=ordered)
      or not order_private.order_transition_allowed(previous,target)) then
    insert into public.order_ingestion_events values(org,'order',event_key,ordered,event_version,event_time,target,payload,false,default);
    update public.orders set status='review_required'::public.order_status,updated_at=now() where id=ordered;
    return ordered;
  end if;
  customer_payload:=payload->'customer';
  if customer_payload is not null then
    customer_key:=nullif(btrim(customer_payload->>'external_id'),'');
    if customer_key is null or nullif(btrim(customer_payload->>'name'),'') is null then
      raise exception 'Cliente inválido' using errcode='22023'; end if;
    insert into public.customers(organization_id,channel,external_customer_id,name,email,phone)
    values(org,channel_name,customer_key,btrim(customer_payload->>'name'),nullif(btrim(customer_payload->>'email'),''),
      nullif(btrim(customer_payload->>'phone'),'')) on conflict(organization_id,channel,external_customer_id)
    do update set name=excluded.name,email=excluded.email,phone=excluded.phone,updated_at=now() returning id into customer_ref;
  end if;
  if ordered is null then
    if target<>'pending' then raise exception 'Pedido deve iniciar pendente' using errcode='22023'; end if;
    insert into public.orders(organization_id,channel,external_order_id,status,customer_id,marketplace_account_id,currency,
      subtotal_minor,discount_minor,fee_minor,freight_minor,tax_minor,total_minor,external_version,last_event_at)
    values(org,channel_name,external_id,'pending'::public.order_status,customer_ref,account_ref,money_currency,
      (totals->>'subtotal_minor')::bigint,(totals->>'discount_minor')::bigint,(totals->>'fee_minor')::bigint,
      (totals->>'freight_minor')::bigint,(totals->>'tax_minor')::bigint,(totals->>'total_minor')::bigint,event_version,event_time)
    returning id into ordered;
    for line in select value from jsonb_array_elements(payload->'items') loop
      if (line->>'quantity')::integer<=0 or (line->>'unit_price_minor')::bigint*(line->>'quantity')::integer
        -(line->>'discount_minor')::bigint+(line->>'fee_minor')::bigint+(line->>'freight_minor')::bigint
        +(line->>'tax_minor')::bigint<>(line->>'total_minor')::bigint then
        raise exception 'Item do pedido inválido' using errcode='23514'; end if;
      insert into public.order_items(organization_id,order_id,variation_id,warehouse_id,quantity,sku_snapshot,title,
        unit_price_minor,discount_minor,fee_minor,freight_minor,tax_minor,total_minor,currency)
      values(org,ordered,(line->>'variation_id')::uuid,(line->>'warehouse_id')::uuid,(line->>'quantity')::integer,
        btrim(line->>'sku'),btrim(line->>'title'),(line->>'unit_price_minor')::bigint,(line->>'discount_minor')::bigint,
        (line->>'fee_minor')::bigint,(line->>'freight_minor')::bigint,(line->>'tax_minor')::bigint,
        (line->>'total_minor')::bigint,money_currency);
    end loop;
    perform order_private.stock_transition(org,ordered,'reserve');
  else
    update public.orders set status=target::public.order_status,customer_id=coalesce(customer_ref,orders.customer_id),
      marketplace_account_id=coalesce(account_ref,orders.marketplace_account_id),currency=money_currency,
      subtotal_minor=(totals->>'subtotal_minor')::bigint,discount_minor=(totals->>'discount_minor')::bigint,
      fee_minor=(totals->>'fee_minor')::bigint,freight_minor=(totals->>'freight_minor')::bigint,
      tax_minor=(totals->>'tax_minor')::bigint,total_minor=(totals->>'total_minor')::bigint,
      external_version=event_version,last_event_at=event_time,updated_at=now() where id=ordered;
    if target='paid' and (select inventory_state from public.orders where id=ordered)='reserved' then
      perform order_private.stock_transition(org,ordered,'capture');
    elsif target='cancelled' and (select inventory_state from public.orders where id=ordered)='reserved' then
      perform order_private.stock_transition(org,ordered,'release'); end if;
  end if;
  address_payload:=payload->'shipping_address';
  if address_payload is not null and customer_ref is not null and not exists(select from public.customer_addresses a
    where a.customer_id=customer_ref and a.line1=address_payload->>'line1' and a.postal_code is not distinct from
    nullif(btrim(address_payload->>'postal_code'),'')) then
    insert into public.customer_addresses(organization_id,customer_id,label,line1,line2,city,region,postal_code,country_code)
    values(org,customer_ref,coalesce(nullif(btrim(address_payload->>'label'),''),'Entrega'),btrim(address_payload->>'line1'),
      nullif(btrim(address_payload->>'line2'),''),btrim(address_payload->>'city'),nullif(btrim(address_payload->>'region'),''),
      nullif(btrim(address_payload->>'postal_code'),''),address_payload->>'country_code');
  end if;
  shipment:=payload->'shipment';
  if shipment is not null then
    select * into shipment_row from public.order_shipments s where s.organization_id=org
      and s.external_shipment_id=shipment->>'external_shipment_id' for update;
    if shipment_row.id is null then
      insert into public.order_shipments(organization_id,order_id,external_shipment_id,status,carrier,tracking_code,external_version,occurred_at)
      values(org,ordered,shipment->>'external_shipment_id',(shipment->>'status')::public.shipment_status,
        nullif(btrim(shipment->>'carrier'),''),nullif(btrim(shipment->>'tracking_code'),''),event_version,event_time);
    elsif event_version>shipment_row.external_version and event_time>=shipment_row.occurred_at and
      order_private.shipment_transition_allowed(shipment_row.status,(shipment->>'status')::public.shipment_status) then
      update public.order_shipments set status=(shipment->>'status')::public.shipment_status,carrier=nullif(btrim(shipment->>'carrier'),''),
        tracking_code=nullif(btrim(shipment->>'tracking_code'),''),external_version=event_version,occurred_at=event_time,updated_at=now()
      where id=shipment_row.id;
    end if;
  end if;
  insert into public.order_ingestion_events values(org,'order',event_key,ordered,event_version,event_time,target,payload,true,default);
  return ordered;
end $$;

create function public.add_order_note(org_id uuid,ordered uuid,note text) returns uuid
language plpgsql security definer set search_path='' as $$declare result uuid; begin
  perform order_private.require_write(org_id);
  if nullif(btrim(note),'') is null or length(note)>2000 then raise exception 'Nota inválida' using errcode='22023'; end if;
  if not exists(select from public.orders where organization_id=org_id and id=ordered) then
    raise exception 'Pedido não encontrado' using errcode='42501'; end if;
  insert into public.order_notes(organization_id,order_id,body,actor_id) values(org_id,ordered,btrim(note),auth.uid())
  returning id into result; return result;
end $$;

create function public.search_orders(org_id uuid,date_from timestamptz default null,date_to timestamptz default null,
 customer_query text default null,sku_query text default null,channel_filter text default null,status_filter text default null,
 result_limit integer default 200)
returns table(id uuid,external_order_id text,channel text,status text,created_at timestamptz,customer_name text,
 currency text,total_minor bigint) language plpgsql stable security definer set search_path='' as $$begin
  if not public.has_permission('orders','read',org_id) then raise exception 'Sem permissão para consultar pedidos' using errcode='42501'; end if;
  if result_limit not between 1 and 500 or date_to is not null and date_from is not null and
    (date_to<=date_from or date_to-date_from>interval '366 days') or length(coalesce(customer_query,''))>120
    or length(coalesce(sku_query,''))>120 then raise exception 'Filtros inválidos' using errcode='22023'; end if;
  return query select o.id,o.external_order_id,o.channel,o.status::text,o.created_at,c.name,o.currency,o.total_minor
  from public.orders o left join public.customers c on (c.organization_id,c.id)=(o.organization_id,o.customer_id)
  where o.organization_id=org_id and (date_from is null or o.created_at>=date_from) and (date_to is null or o.created_at<date_to)
    and (nullif(btrim(customer_query),'') is null or c.name ilike '%'||btrim(customer_query)||'%')
    and (nullif(btrim(sku_query),'') is null or exists(select from public.order_items i where i.order_id=o.id
      and i.sku_snapshot ilike '%'||btrim(sku_query)||'%'))
    and (nullif(btrim(channel_filter),'') is null or o.channel=channel_filter)
    and (nullif(btrim(status_filter),'') is null or o.status::text=status_filter)
  order by o.created_at desc,o.id limit result_limit;
end $$;

create function public.get_order_details(org_id uuid,ordered uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$declare result jsonb; begin
  if not public.has_permission('orders','read',org_id) or not exists(select from public.orders where organization_id=org_id and id=ordered) then
    raise exception 'Sem permissão para consultar pedido' using errcode='42501'; end if;
  select jsonb_build_object('order',to_jsonb(o),'customer',to_jsonb(c),
    'items',coalesce((select jsonb_agg(to_jsonb(i) order by i.sku_snapshot,i.variation_id) from public.order_items i where i.order_id=o.id),'[]'),
    'payments',coalesce((select jsonb_agg(to_jsonb(p) order by p.occurred_at,p.id) from public.order_payments p where p.order_id=o.id),'[]'),
    'shipments',coalesce((select jsonb_agg(to_jsonb(s) order by s.occurred_at,s.id) from public.order_shipments s where s.order_id=o.id),'[]'),
    'returns',coalesce((select jsonb_agg(to_jsonb(r) order by r.occurred_at,r.id) from public.order_returns r where r.order_id=o.id),'[]'),
    'refunds',coalesce((select jsonb_agg(to_jsonb(r) order by r.occurred_at,r.id) from public.order_refunds r where r.order_id=o.id),'[]'),
    'notes',coalesce((select jsonb_agg(to_jsonb(n) order by n.created_at,n.id) from public.order_notes n where n.order_id=o.id),'[]'),
    'events',coalesce((select jsonb_agg(jsonb_build_object('id',e.external_event_id,'kind',e.kind,'status',e.status,
      'occurred_at',e.occurred_at,'accepted',e.accepted) order by e.occurred_at,e.external_event_id)
      from public.order_ingestion_events e where e.order_id=o.id),'[]')) into result
  from public.orders o left join public.customers c on (c.organization_id,c.id)=(o.organization_id,o.customer_id)
  where o.organization_id=org_id and o.id=ordered; return result;
end $$;

revoke all on function public.ingest_order_snapshot(jsonb),public.record_payment_event(jsonb),public.record_return_event(jsonb),
 public.add_order_note(uuid,uuid,text),public.search_orders(uuid,timestamptz,timestamptz,text,text,text,text,integer),
 public.get_order_details(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.ingest_order_snapshot(jsonb),public.record_payment_event(jsonb),public.record_return_event(jsonb),
 public.add_order_note(uuid,uuid,text),public.search_orders(uuid,timestamptz,timestamptz,text,text,text,text,integer),
 public.get_order_details(uuid,uuid) to authenticated;
revoke all on all functions in schema order_private from public,anon,authenticated,service_role;
set check_function_bodies=on;
