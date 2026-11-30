create or replace function public.apply_inventory_command(
  org_id uuid, variation_id uuid, warehouse_id uuid, operation text, quantity integer,
  idempotency_key text, actor_id uuid, reason text default null,
  destination_warehouse_id uuid default null, reservation_id uuid default null
) returns table (movement_id uuid, new_available integer)
language plpgsql security definer set search_path = '' as $$
begin
  if actor_id is null or actor_id is distinct from auth.uid() or not exists (
    select from public.organization_members m where m.organization_id = org_id
      and m.user_id = actor_id and m.role in ('owner','member') for share
  ) then
    raise exception 'Sem permissão para movimentar estoque' using errcode = '42501';
  end if;
  if $10 is not null and exists (
    select from public.order_items i where i.organization_id=$1 and i.reservation_id=$10
  ) then
    raise exception 'Reserva vinculada a pedido' using errcode='42501';
  end if;
  return query select * from inventory_private.apply_inventory_command(
    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10);
end $$;
