create table public.stock_balances (
  organization_id uuid not null,
  variation_id uuid not null,
  warehouse_id uuid not null,
  sellable_physical integer not null default 0,
  reserved integer not null default 0 check (reserved >= 0 and reserved <= sellable_physical),
  available integer generated always as (sellable_physical - reserved) stored,
  primary key (organization_id, variation_id, warehouse_id),
  foreign key (organization_id, variation_id) references public.variations (organization_id, id),
  foreign key (organization_id, warehouse_id) references public.warehouses (organization_id, id)
);

create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  variation_id uuid not null,
  warehouse_id uuid not null,
  destination_warehouse_id uuid,
  reservation_id uuid,
  operation text not null,
  quantity integer not null check (quantity > 0),
  idempotency_key text not null,
  actor_id uuid not null,
  reason text,
  new_available integer not null check (new_available >= 0),
  created_at timestamptz not null default now(),
  unique (organization_id, idempotency_key),
  unique (organization_id, id),
  foreign key (organization_id, variation_id, warehouse_id) references public.stock_balances,
  foreign key (organization_id, variation_id, destination_warehouse_id) references public.stock_balances
);

create table public.stock_reservations (
  organization_id uuid not null,
  id uuid primary key,
  remaining integer not null check (remaining >= 0),
  foreign key (organization_id, id) references public.stock_movements (organization_id, id)
);

create table public.inventory_adjustments (
  organization_id uuid not null,
  movement_id uuid primary key,
  reason text not null check (btrim(reason) <> ''),
  foreign key (organization_id, movement_id) references public.stock_movements (organization_id, id)
);

do $$
declare rel text;
begin
  foreach rel in array array['stock_balances','stock_movements','stock_reservations','inventory_adjustments'] loop
    execute format('alter table public.%I enable row level security', rel);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', rel);
    execute format('grant select on public.%I to authenticated', rel);
    execute format('create policy organization_read on public.%I for select to authenticated using
      (organization_id in (select m.organization_id from public.organization_members m))', rel);
  end loop;
end $$;

create function public.apply_inventory_command(
  org_id uuid, variation_id uuid, warehouse_id uuid, operation text, quantity integer,
  idempotency_key text, actor_id uuid, reason text default null,
  destination_warehouse_id uuid default null, reservation_id uuid default null
) returns table (movement_id uuid, new_available integer)
language plpgsql security definer set search_path = '' as $$
declare
  prior public.stock_movements;
  result_id uuid;
  available_after integer;
  physical_delta integer := 0;
  reserved_delta integer := 0;
begin
  if actor_id is null or actor_id is distinct from auth.uid() or not exists (
    select from public.organization_members m where m.organization_id = org_id
      and m.user_id = actor_id and m.role in ('owner','member') for share
  ) then
    raise exception 'Sem permissão para movimentar estoque' using errcode = '42501';
  end if;
  if quantity is null or quantity <= 0 or nullif(btrim(idempotency_key),'') is null
    or operation is null or operation not in ('adjust_in','adjust_out','sale','transfer','reserve','release','capture')
    or (operation in ('adjust_in','adjust_out') and nullif(btrim(reason),'') is null)
    or (operation = 'transfer') <> (destination_warehouse_id is not null)
    or destination_warehouse_id = warehouse_id
    or (operation in ('release','capture')) <> (reservation_id is not null)
  then raise exception 'Comando de estoque inválido' using errcode = '22023';
  end if;

  -- Separate lock namespaces for retries and for all warehouses of a variation.
  perform pg_catalog.pg_advisory_xact_lock(3101, pg_catalog.hashtext(org_id::text || idempotency_key));
  select m.* into prior from public.stock_movements m
    where m.organization_id = org_id and m.idempotency_key = $6;
  if found then
    if row(prior.variation_id,prior.warehouse_id,prior.operation,prior.quantity,prior.actor_id,
           prior.reason,prior.destination_warehouse_id,prior.reservation_id)
       is distinct from row($2,$3,$4,$5,$7,$8,$9,$10) then
      raise exception 'Chave já utilizada para outro comando' using errcode = '22023';
    end if;
    return query select prior.id, prior.new_available;
    return;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(3102, pg_catalog.hashtext(org_id::text || variation_id::text));
  insert into public.stock_balances (organization_id,variation_id,warehouse_id)
    values ($1,$2,$3) on conflict do nothing;

  if operation in ('sale','transfer','adjust_out','capture') then physical_delta := -quantity;
  elsif operation = 'adjust_in' then physical_delta := quantity;
  end if;
  if operation = 'reserve' then reserved_delta := quantity;
  elsif operation in ('release','capture') then
    update public.stock_reservations r set remaining = remaining - $5
      from public.stock_movements m where r.id = $10 and m.id = r.id and m.organization_id = $1
      and m.variation_id = $2 and m.warehouse_id = $3 and r.remaining >= $5;
    if not found then raise exception 'Reserva insuficiente' using errcode = '23514'; end if;
    reserved_delta := -quantity;
  end if;

  update public.stock_balances b set sellable_physical = b.sellable_physical + physical_delta,
    reserved = b.reserved + reserved_delta where b.organization_id = $1 and b.variation_id = $2
    and b.warehouse_id = $3 and b.available::bigint + physical_delta - reserved_delta >= 0
    returning b.available into available_after;
  if not found then raise exception 'Saldo insuficiente' using errcode = '23514'; end if;

  if operation = 'transfer' then
    insert into public.stock_balances as b (organization_id,variation_id,warehouse_id,sellable_physical)
      values ($1,$2,$9,$5) on conflict on constraint stock_balances_pkey
      do update set sellable_physical = b.sellable_physical + excluded.sellable_physical;
  end if;
  insert into public.stock_movements (organization_id,variation_id,warehouse_id,operation,quantity,
    idempotency_key,actor_id,reason,destination_warehouse_id,reservation_id,new_available)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,available_after) returning id into result_id;
  if operation = 'reserve' then
    insert into public.stock_reservations values (org_id,result_id,quantity);
  elsif operation in ('adjust_in','adjust_out') then
    insert into public.inventory_adjustments values (org_id,result_id,reason);
  end if;
  return query select result_id, available_after;
end $$;

revoke all on function public.apply_inventory_command(uuid,uuid,uuid,text,integer,text,uuid,text,uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.apply_inventory_command(uuid,uuid,uuid,text,integer,text,uuid,text,uuid,uuid)
  to authenticated;
