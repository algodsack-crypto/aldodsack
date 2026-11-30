alter function public.ingest_order_snapshot(jsonb) rename to ingest_order_snapshot_unchecked;
revoke all on function public.ingest_order_snapshot_unchecked(jsonb) from public,anon,authenticated,service_role;

create function public.ingest_order_snapshot(payload jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare org uuid; ordered uuid; prior public.order_ingestion_events; event_key text; event_version bigint;
  event_time timestamptz; target text; previous text; canonical_items jsonb; incoming_items jsonb;
begin
  org:=(payload->>'organization_id')::uuid; event_key:=nullif(btrim(payload->>'event_id'),'');
  event_version:=(payload->>'version')::bigint; event_time:=(payload->>'occurred_at')::timestamptz; target:=payload->>'status';
  perform order_private.require_write(org);
  select o.id,o.status::text into ordered,previous from public.orders o where o.organization_id=org
    and o.channel=payload->>'channel' and o.external_order_id=payload->>'external_order_id' for update;
  if ordered is null then return public.ingest_order_snapshot_unchecked(payload); end if;
  select * into prior from public.order_ingestion_events where organization_id=org and kind='order' and external_event_id=event_key;
  if found then return public.ingest_order_snapshot_unchecked(payload); end if;
  if event_key is null or event_version<=0 or event_time is null then
    raise exception 'Snapshot de pedido inválido' using errcode='22023'; end if;
  if event_version<=(select external_version from public.orders where id=ordered)
    or event_time<(select last_event_at from public.orders where id=ordered)
    or not order_private.order_transition_allowed(previous,target) then
    insert into public.order_ingestion_events values(org,'order',event_key,ordered,event_version,event_time,target,payload,false,default);
    return ordered;
  end if;
  if jsonb_typeof(payload->'items') is distinct from 'array' then
    raise exception 'Itens do pedido inválidos' using errcode='22023'; end if;
  select jsonb_agg(jsonb_build_object('variation_id',i.variation_id,'warehouse_id',i.warehouse_id,'quantity',i.quantity)
    order by i.variation_id,i.warehouse_id) into canonical_items from public.order_items i where i.order_id=ordered;
  select jsonb_agg(jsonb_build_object('variation_id',(x->>'variation_id')::uuid,'warehouse_id',(x->>'warehouse_id')::uuid,
    'quantity',(x->>'quantity')::integer) order by (x->>'variation_id')::uuid,(x->>'warehouse_id')::uuid)
    into incoming_items from jsonb_array_elements(payload->'items') x;
  if canonical_items is distinct from incoming_items then
    insert into public.order_ingestion_events values(org,'order',event_key,ordered,event_version,event_time,target,payload,false,default);
    return ordered;
  end if;
  return public.ingest_order_snapshot_unchecked(payload);
end $$;

create or replace function public.record_payment_event(payload jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare org uuid; event_key text; event_version bigint; event_time timestamptz; target public.payment_status;
  ordered uuid; order_status text; order_total bigint; payment public.order_payments; prior public.order_ingestion_events;
  refund jsonb; refund_amount bigint; resulting_refund bigint; captured_total bigint;
begin
  org:=(payload->>'organization_id')::uuid; event_key:=nullif(btrim(payload->>'event_id'),'');
  event_version:=(payload->>'version')::bigint; event_time:=(payload->>'occurred_at')::timestamptz;
  target:=(payload->>'status')::public.payment_status; refund:=payload->'refund';
  perform order_private.require_write(org);
  if jsonb_typeof(payload)<>'object' or pg_column_size(payload)>262144 or event_key is null or event_version<=0
    or event_time is null or not order_private.valid_currency(payload->>'currency') then
    raise exception 'Evento de pagamento inválido' using errcode='22023'; end if;
  select id,status::text,total_minor into ordered,order_status,order_total from public.orders where organization_id=org
    and channel=payload->>'channel' and external_order_id=payload->>'external_order_id' for update;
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
      return payment.id;
    end if;
    resulting_refund:=payment.refunded_minor;
    if refund is not null then
      refund_amount:=(refund->>'amount_minor')::bigint;
      if refund_amount<=0 or nullif(btrim(refund->>'external_refund_id'),'') is null
        or resulting_refund+refund_amount>payment.amount_minor then
        raise exception 'Valor de reembolso inválido' using errcode='23514'; end if;
      resulting_refund:=resulting_refund+refund_amount;
    end if;
    if target='partially_refunded' and not(resulting_refund>0 and resulting_refund<payment.amount_minor)
      or target='refunded' and resulting_refund<>payment.amount_minor
      or target not in('partially_refunded','refunded') and refund is not null then
      raise exception 'Situação de reembolso inconsistente' using errcode='23514';
    end if;
    if refund is not null then
      insert into public.order_refunds(organization_id,order_id,payment_id,external_refund_id,amount_minor,currency,occurred_at)
      values(org,ordered,payment.id,refund->>'external_refund_id',refund_amount,payment.currency,event_time);
    end if;
    update public.order_payments set status=target,refunded_minor=resulting_refund,external_version=event_version,
      occurred_at=event_time,updated_at=now() where id=payment.id returning * into payment;
  end if;
  if target='captured' then
    select coalesce(sum(amount_minor),0) into captured_total from public.order_payments where order_id=ordered
      and status in('captured','partially_refunded','refunded');
    if captured_total>=order_total and captured_total>0 and order_status in('confirmed','paid') then
      perform order_private.stock_transition(org,ordered,'capture');
      update public.orders set status='paid'::public.order_status,updated_at=now() where id=ordered;
      update public.order_items i set cost_snapshot_minor=order_private.variation_cost(org,i.variation_id,i.warehouse_id)
        where i.order_id=ordered and i.cost_snapshot_minor is null;
    end if;
  end if;
  insert into public.order_ingestion_events values(org,'payment',event_key,ordered,event_version,event_time,target::text,payload,true,default);
  return payment.id;
end $$;

create function order_private.restore_return(org uuid,returned uuid,event_time timestamptz) returns void
language plpgsql set search_path='' as $$
declare line record; movement uuid;
begin
  for line in with recursive expanded(variation_id,warehouse_id,quantity) as(
    select i.variation_id,i.warehouse_id,i.quantity::bigint from public.order_return_items i where i.return_id=returned
    union all
    select k.component_id,e.warehouse_id,e.quantity*k.quantity from expanded e
      join public.kit_components k on k.organization_id=org and k.kit_id=e.variation_id
  ), leaves as(
    select e.variation_id,e.warehouse_id,sum(e.quantity)::integer quantity from expanded e
    where not exists(select from public.kit_components k where k.organization_id=org and k.kit_id=e.variation_id)
    group by e.variation_id,e.warehouse_id
  ) select * from leaves order by variation_id,warehouse_id loop
    select c.movement_id into movement from inventory_private.apply_inventory_command(org,line.variation_id,line.warehouse_id,
      'adjust_in',line.quantity,format('return:%s:%s:%s',returned,line.variation_id,line.warehouse_id),auth.uid(),
      'Devolução aceita',null,null)c;
  end loop;
  update public.order_returns set stock_restored_at=event_time where id=returned;
end $$;

create or replace function public.record_return_event(payload jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare org uuid; event_key text; event_version bigint; event_time timestamptz; target public.return_status;
  ordered uuid; order_state text; returned public.order_returns; prior public.order_ingestion_events;
  item public.order_return_items; raw_item jsonb; stored_items jsonb; incoming_items jsonb;
begin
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
      return null;
    end if;
    for raw_item in select value from jsonb_array_elements(payload->'items') loop
      if (raw_item->>'quantity')::integer<=0 or not exists(select from public.order_items i where i.organization_id=org
        and i.order_id=ordered and i.variation_id=(raw_item->>'variation_id')::uuid
        and i.warehouse_id=(raw_item->>'warehouse_id')::uuid and i.quantity>=(raw_item->>'quantity')::integer) then
        raise exception 'Item não pertence ao pedido ou excede a venda' using errcode='23514'; end if;
    end loop;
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
      return returned.id;
    end if;
    select jsonb_agg(jsonb_build_object('variation_id',i.variation_id,'warehouse_id',i.warehouse_id,'quantity',i.quantity)
      order by i.variation_id,i.warehouse_id) into stored_items from public.order_return_items i where i.return_id=returned.id;
    select jsonb_agg(jsonb_build_object('variation_id',(x->>'variation_id')::uuid,'warehouse_id',(x->>'warehouse_id')::uuid,
      'quantity',(x->>'quantity')::integer) order by (x->>'variation_id')::uuid,(x->>'warehouse_id')::uuid)
      into incoming_items from jsonb_array_elements(payload->'items') x;
    if stored_items is distinct from incoming_items then raise exception 'Itens da devolução divergentes' using errcode='23514'; end if;
    if target='accepted' and exists(select from public.order_return_items current_item
      join public.order_items sold on sold.order_id=ordered and sold.variation_id=current_item.variation_id
        and sold.warehouse_id=current_item.warehouse_id where current_item.return_id=returned.id and
      current_item.quantity+coalesce((select sum(other_item.quantity) from public.order_return_items other_item
        join public.order_returns other_return on other_return.id=other_item.return_id
        where other_return.order_id=ordered and other_return.status='accepted' and other_return.id<>returned.id
          and other_item.variation_id=current_item.variation_id and other_item.warehouse_id=current_item.warehouse_id),0)>sold.quantity) then
      raise exception 'Quantidade devolvida excede a quantidade vendida' using errcode='23514';
    end if;
    update public.order_returns set status=target,external_version=event_version,occurred_at=event_time,updated_at=now()
      where id=returned.id returning * into returned;
  end if;
  if target='accepted' and returned.stock_restored_at is null then
    if not public.has_permission('inventory','adjust',org) then raise exception 'Sem permissão para restaurar estoque' using errcode='42501'; end if;
    perform order_private.restore_return(org,returned.id,event_time);
  end if;
  insert into public.order_ingestion_events values(org,'return',event_key,ordered,event_version,event_time,target::text,payload,true,default);
  return returned.id;
end $$;

revoke all on function public.ingest_order_snapshot(jsonb),public.record_payment_event(jsonb),public.record_return_event(jsonb)
  from public,anon,authenticated,service_role;
revoke all on function order_private.restore_return(uuid,uuid,timestamptz)
  from public,anon,authenticated,service_role;
grant execute on function public.ingest_order_snapshot(jsonb),public.record_payment_event(jsonb),public.record_return_event(jsonb)
  to authenticated;
revoke all on function order_private.restore_return(uuid,uuid,timestamptz) from public,anon,authenticated,service_role;
