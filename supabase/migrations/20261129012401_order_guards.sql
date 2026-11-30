create schema inventory_private;
revoke all on schema inventory_private from public, anon, authenticated, service_role;

alter function public.apply_inventory_command(uuid,uuid,uuid,text,integer,text,uuid,text,uuid,uuid)
  set schema inventory_private;
revoke all on function inventory_private.apply_inventory_command(uuid,uuid,uuid,text,integer,text,uuid,text,uuid,uuid)
  from public, anon, authenticated, service_role;

create index order_items_reservation_idx on public.order_items(reservation_id)
  where reservation_id is not null;

create function public.apply_inventory_command(
  org_id uuid, variation_id uuid, warehouse_id uuid, operation text, quantity integer,
  idempotency_key text, actor_id uuid, reason text default null,
  destination_warehouse_id uuid default null, reservation_id uuid default null
) returns table (movement_id uuid, new_available integer)
language plpgsql security definer set search_path = '' as $$
begin
  if $10 is not null and exists (
    select from public.order_items i where i.organization_id=$1 and i.reservation_id=$10
  ) then
    raise exception 'Reserva vinculada a pedido' using errcode='42501';
  end if;
  return query select * from inventory_private.apply_inventory_command(
    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10);
end $$;

revoke all on function public.apply_inventory_command(uuid,uuid,uuid,text,integer,text,uuid,text,uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.apply_inventory_command(uuid,uuid,uuid,text,integer,text,uuid,text,uuid,uuid)
  to authenticated;

create or replace function public.apply_order_event(org_id uuid, channel text, external_order_id text,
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

  if exists(select from jsonb_array_elements(items) as x(item)
    where jsonb_typeof(item) <> 'object'
      or jsonb_typeof(item->'variation_id') is distinct from 'string'
      or jsonb_typeof(item->'warehouse_id') is distinct from 'string'
      or jsonb_typeof(item->'quantity') is distinct from 'number'
      or (item->>'quantity') !~ '^[1-9][0-9]*$'
      or item - array['variation_id','warehouse_id','quantity'] <> '{}'::jsonb) then
    raise exception 'Item de pedido inválido' using errcode='22023';
  end if;
  -- The owner attests that dispatch records were checked before restoring stock.
  if target='cancelled_before_dispatch' and not exists (
    select from public.organization_members m where m.organization_id=$1
      and m.user_id=auth.uid() and m.role='owner' for share
  ) then
    raise exception 'Confirmação de expedição exige proprietário' using errcode='42501';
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
      when previous in ('paid','cancellation_review') and target='cancelled' then
        target := 'cancellation_review';
      when previous in ('paid','cancellation_review') and target='cancelled_before_dispatch' then
        op := 'adjust_in';
      when previous='cancelled_before_dispatch' and target='cancelled' then
        target := previous;
      when previous='cancellation_review' and target='shipped' then target := 'return_requested';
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
      select c.movement_id into movement from inventory_private.apply_inventory_command($1,line.variation_id,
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
