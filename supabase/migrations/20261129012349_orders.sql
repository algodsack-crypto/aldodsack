create type public.order_status as enum ('pending','paid','shipped','cancelled','return_requested',
  'return_received','return_sellable','return_unsellable');

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations,
  channel text not null,
  external_order_id text not null,
  status public.order_status not null,
  created_at timestamptz not null default now(),
  unique (organization_id,id),
  unique (organization_id,channel,external_order_id)
);

alter table public.stock_reservations add unique (organization_id,id);

create table public.order_items (
  organization_id uuid not null,
  order_id uuid not null,
  variation_id uuid not null,
  warehouse_id uuid not null,
  quantity integer not null check (quantity > 0),
  reservation_id uuid,
  primary key (order_id,variation_id,warehouse_id),
  foreign key (organization_id,order_id) references public.orders(organization_id,id),
  foreign key (organization_id,variation_id) references public.variations(organization_id,id),
  foreign key (organization_id,warehouse_id) references public.warehouses(organization_id,id),
  foreign key (organization_id,reservation_id) references public.stock_reservations(organization_id,id)
);

create table public.order_events (
  organization_id uuid not null,
  order_id uuid not null,
  event_id text not null,
  status public.order_status not null,
  items jsonb not null,
  actor_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (order_id,event_id),
  foreign key (organization_id,order_id) references public.orders(organization_id,id)
);

do $$
declare rel text;
begin
  foreach rel in array array['orders','order_items','order_events'] loop
    execute format('alter table public.%I enable row level security',rel);
    execute format('revoke all on public.%I from public,anon,authenticated,service_role',rel);
    execute format('grant select on public.%I to authenticated',rel);
    execute format('create policy organization_read on public.%I for select to authenticated using
      (organization_id in (select m.organization_id from public.organization_members m))',rel);
  end loop;
end $$;

create function public.apply_order_event(org_id uuid, channel text, external_order_id text,
  event_id text, status text, items jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  oid uuid;
  previous public.order_status;
  target public.order_status := status::public.order_status;
  prior public.order_events;
  line public.order_items;
  op text;
  movement uuid;
  stored jsonb;
begin
  if not exists(select from public.organization_members m where m.organization_id=$1
    and m.user_id=auth.uid() and m.role in ('owner','member') for share) then
    raise exception 'Sem permissão para alterar pedidos' using errcode='42501';
  end if;
  if nullif(btrim(channel),'') is null or nullif(btrim(external_order_id),'') is null
    or nullif(btrim(event_id),'') is null or status is null
    or jsonb_typeof(items) is distinct from 'array' then
    raise exception 'Evento inválido' using errcode='22023';
  end if;

  insert into public.orders(organization_id,channel,external_order_id,status)
    values ($1,$2,$3,target) on conflict on constraint orders_organization_id_channel_external_order_id_key
    do nothing returning id into oid;
  if oid is null then
    select o.id,o.status into strict oid,previous from public.orders o
      where o.organization_id=$1 and o.channel=$2 and o.external_order_id=$3 for update;
    select e.* into prior from public.order_events e where e.order_id=oid and e.event_id=$4;
    if found then
      if prior.status::text<>$5 or prior.items<>$6 then
        raise exception 'Evento repetido com dados diferentes' using errcode='22023';
      end if;
      return oid;
    end if;
  end if;

  if previous is null and target in ('pending','paid') then
    if items='[]' then raise exception 'Pedido sem itens' using errcode='22023'; end if;
    insert into public.order_items(organization_id,order_id,variation_id,warehouse_id,quantity)
      select $1,oid,i.* from jsonb_to_recordset(items) as i(variation_id uuid,warehouse_id uuid,quantity integer);
    op := case target when 'pending' then 'reserve' else 'sale' end;
  else
    if items<>'[]' then
      select jsonb_agg(jsonb_build_object('variation_id',i.variation_id,'warehouse_id',i.warehouse_id,
        'quantity',i.quantity)) into stored from public.order_items i where i.order_id=oid;
      if stored is null or jsonb_array_length(items)<>jsonb_array_length(stored)
        or not (items @> stored and stored @> items) then
        raise exception 'Itens diferentes do pedido' using errcode='22023';
      end if;
    end if;
    case
      when previous=target then null;
      when previous='pending' and target='paid' then op := 'capture';
      when previous='pending' and target='cancelled' then op := 'release';
      when previous='paid' and target='cancelled' then op := 'adjust_in';
      when previous='paid' and target='shipped' then null;
      when previous in ('shipped','return_requested') and target in ('cancelled','return_requested') then
        target := 'return_requested';
      when previous in ('shipped','return_requested') and target='return_received' then null;
      when previous='return_received' and target='return_sellable' then op := 'adjust_in';
      when previous='return_received' and target='return_unsellable' then null;
      else raise exception 'Transição de pedido inválida' using errcode='22023';
    end case;
  end if;

  if op is not null then
    for line in select i.* from public.order_items i where i.order_id=oid order by i.variation_id,i.warehouse_id loop
      select c.movement_id into movement from public.apply_inventory_command($1,line.variation_id,
        line.warehouse_id,op,line.quantity,jsonb_build_array('order',oid,$4,line.variation_id,line.warehouse_id)::text,
        auth.uid(),'Pedido ' || $3,null,case when op in ('capture','release') then line.reservation_id end) c;
      if op='reserve' then
        update public.order_items i set reservation_id=movement where i.order_id=oid
          and i.variation_id=line.variation_id and i.warehouse_id=line.warehouse_id;
      end if;
    end loop;
  end if;
  insert into public.order_events(organization_id,order_id,event_id,status,items,actor_id)
    values ($1,oid,$4,$5::public.order_status,$6,auth.uid());
  update public.orders set status=target where id=oid;
  return oid;
end $$;

revoke all on function public.apply_order_event(uuid,text,text,text,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.apply_order_event(uuid,text,text,text,text,jsonb) to authenticated;
