-- FULL is provider-managed. Only the origin warehouse participates in the ERP ledger.
create table ml_private.full_shipments (
  org uuid not null, account uuid not null, id uuid not null,
  channel text not null default 'ML' check(channel='ML'),
  -- Client-supplied shipment IDs must not let a caller pre-seed ledger idempotency keys.
  stock_key uuid not null default gen_random_uuid(),
  warehouse uuid, created timestamptz not null default clock_timestamp(),
  status text not null default 'draft' check(status in
    ('draft','preparing','awaiting','scheduled','ready','transit','received','checking','finished','discrepancy','cancelled')),
  reference text not null, center text not null, appointment text not null,
  original jsonb not null,
  primary key(org,account,id),
  foreign key(org,channel,account) references public.marketplace_accounts(organization_id,channel,id),
  foreign key(org,warehouse) references public.warehouses(organization_id,id)
);
create unique index full_authorized_reference on ml_private.full_shipments(org,account,lower(reference))
  where status not in ('draft','preparing','awaiting','cancelled');

create table ml_private.full_shipment_lines (
  org uuid not null, account uuid not null, shipment uuid not null,
  item text not null, box text not null, position integer not null,
  qty integer not null check(qty>0), checked integer not null default 0,
  dispatched integer not null default 0, received integer not null default 0,
  variation uuid, inventory text,
  primary key(org,account,shipment,item,box),
  foreign key(org,account,shipment) references ml_private.full_shipments,
  foreign key(org,variation) references public.variations(organization_id,id),
  check(0<=received and received<=dispatched and dispatched<=checked and checked<=qty)
);

-- Freeze component quantities at reservation, even if a kit is edited later.
create table ml_private.full_allocations (
  org uuid not null, account uuid not null, shipment uuid not null, variation uuid not null,
  qty integer not null check(qty>0), reservation uuid not null unique, settlement uuid unique,
  primary key(org,account,shipment,variation),
  foreign key(org,account,shipment) references ml_private.full_shipments,
  foreign key(org,variation) references public.variations(organization_id,id),
  foreign key(org,reservation) references public.stock_reservations(organization_id,id),
  foreign key(org,settlement) references public.stock_movements(organization_id,id)
);

create table ml_private.full_events (
  org uuid not null, account uuid not null, shipment uuid not null,
  seq bigint generated always as identity, at timestamptz not null default clock_timestamp(),
  actor uuid not null references auth.users, status text not null, token uuid, item text, box text,
  primary key(org,account,shipment,seq),
  foreign key(org,account,shipment) references ml_private.full_shipments
);
create unique index full_scan_token on ml_private.full_events(org,account,token) where token is not null;
alter table ml_private.full_shipments enable row level security;
alter table ml_private.full_shipment_lines enable row level security;
alter table ml_private.full_allocations enable row level security;
alter table ml_private.full_events enable row level security;
revoke all on ml_private.full_shipments,ml_private.full_shipment_lines,ml_private.full_allocations,
  ml_private.full_events from public,anon,authenticated,service_role;

-- Keep the order guard and protect FULL holds from inventory, Edge and AI commands alike.
create or replace function public.apply_inventory_command(
  org_id uuid,variation_id uuid,warehouse_id uuid,operation text,quantity integer,
  idempotency_key text,actor_id uuid,reason text default null,
  destination_warehouse_id uuid default null,reservation_id uuid default null
) returns table(movement_id uuid,new_available integer)
language plpgsql security definer set search_path='' as $$
declare required_action text:=inventory_private.inventory_action(operation);
begin
  if actor_id is null or actor_id is distinct from auth.uid() or required_action is null
    or not public.has_permission('inventory',required_action,org_id) then
    raise exception 'Sem permissão para movimentar estoque' using errcode='42501';
  end if;
  if reservation_id is not null and (exists(select from public.order_items i
      where i.organization_id=$1 and i.reservation_id=$10)
    or exists(select from public.order_inventory_allocations a
      where a.organization_id=$1 and a.reservation_id=$10)) then
    raise exception 'Reserva vinculada a pedido' using errcode='42501';
  end if;
  if exists(select from ml_private.full_allocations a where a.org=$1 and a.reservation=$10) then
    raise exception 'Reserva vinculada a remessa FULL' using errcode='42501';
  end if;
  return query select * from inventory_private.apply_inventory_command($1,$2,$3,$4,$5,$6,$7,$8,$9,$10);
end $$;

create function ml_private.full_shipment_json(s ml_private.full_shipments) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('id',s.id,'status',s.status,'reference',s.reference,'center',s.center,
    'appointment',s.appointment,'created',s.created,'boxes',s.original->'boxes',
    'lines',(select jsonb_agg(jsonb_build_object('id',l.item,'box',l.box,'qty',l.qty,
      'checked',l.checked,'received',l.received) order by l.position)
      from ml_private.full_shipment_lines l where (l.org,l.account,l.shipment)=(s.org,s.account,s.id)),
    'history',(select jsonb_agg(jsonb_build_object('at',e.at,'status',e.status,'actor',e.actor) order by e.seq)
      from ml_private.full_events e where (e.org,e.account,e.shipment)=(s.org,s.account,s.id) and e.token is null))
$$;

create function public.full_shipments(org_id uuid,account_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.has_permission('inventory','read',$1) or not exists(
    select from public.marketplace_accounts a where (a.organization_id,a.channel,a.id)=($1,'ML',$2)
  ) then raise exception 'Conta ML indisponível' using errcode='42501'; end if;
  return (select coalesce(jsonb_agg(ml_private.full_shipment_json(s) order by s.created desc,s.id),'[]')
    from ml_private.full_shipments s where (s.org,s.account)=($1,$2));
end $$;

-- Lock both the confirmed inventory identity and the local mapping until commit.
create function ml_private.full_validate_items(s ml_private.full_shipments) returns void
language plpgsql set search_path='' as $$
declare line record; sku uuid; inventory_id text;
begin
  for line in select distinct item,variation,inventory from ml_private.full_shipment_lines
    where (org,account,shipment)=(s.org,s.account,s.id) order by item
  loop
    select m.variation_id,f.inventory into sku,inventory_id
      from ml_private.full_items f join public.listing_mappings m
        on (m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id)
          =(f.org,'ML',f.account,f.mlb,f.variant)
      where (f.org,f.account,f.mlb,f.variant)=(s.org,s.account,split_part(line.item,':',1),split_part(line.item,':',2))
        and f.restricted is false and f.inventory ~ '[^[:space:]]' for share of f,m;
    if not found or (line.variation is not null and
      (line.variation,line.inventory) is distinct from (sku,inventory_id)) then
      raise exception 'Item FULL restrito, sem inventário confirmado ou com vínculo inválido: %',line.item using errcode='23514';
    end if;
    if line.variation is null then
      update ml_private.full_shipment_lines set variation=sku,inventory=inventory_id
        where (org,account,shipment,item)=(s.org,s.account,s.id,line.item);
    end if;
  end loop;
end $$;

create function ml_private.full_move(s ml_private.full_shipments,op text) returns jsonb
language plpgsql set search_path='' as $$
declare line record; movement uuid; movements jsonb:='[]';
begin
  if op='reserve' then
    -- Serialize kit expansion with save_catalog_item, then use the ledger's SKU locks in UUID order.
    perform pg_advisory_xact_lock(3103,hashtext(s.org::text));
  end if;
  for line in
    with recursive parts(sku,units) as (
      select l.variation,l.qty::numeric from ml_private.full_shipment_lines l
        where op='reserve' and (l.org,l.account,l.shipment)=(s.org,s.account,s.id)
      union all
      select k.component_id,p.units*k.quantity from parts p join public.kit_components k
        on (k.organization_id,k.kit_id)=(s.org,p.sku)
    )
    select p.sku,sum(p.units) qty,null::uuid reservation from parts p
      where not exists(select from public.kit_components k where (k.organization_id,k.kit_id)=(s.org,p.sku))
      group by p.sku
    union all
    select a.variation,a.qty,a.reservation from ml_private.full_allocations a
      where op in ('release','capture') and (a.org,a.account,a.shipment)=(s.org,s.account,s.id)
        and a.settlement is null
    order by 1
  loop
    if line.qty>2147483647 then raise exception 'Quantidade FULL excede o limite' using errcode='22023'; end if;
    select c.movement_id into strict movement from inventory_private.apply_inventory_command(
      s.org,line.sku,s.warehouse,op,line.qty::integer,
      format('full:%s:%s:%s:%s',s.account,s.stock_key,op,line.sku),auth.uid(),'Remessa FULL '||s.id,null,line.reservation)c;
    if op='reserve' then
      insert into ml_private.full_allocations(org,account,shipment,variation,qty,reservation)
        values(s.org,s.account,s.id,line.sku,line.qty,movement);
    else
      update ml_private.full_allocations set settlement=movement where reservation=line.reservation;
    end if;
    movements:=movements||jsonb_build_array(movement);
  end loop;
  if movements='[]' then raise exception 'Remessa sem alocações disponíveis' using errcode='23514'; end if;
  return movements;
end $$;

create function ml_private.full_pack(s ml_private.full_shipments) returns void
language plpgsql set search_path='' as $$
declare boxes jsonb:=s.original->'boxes'; lines jsonb:=s.original->'lines'; b jsonb; l jsonb; pos integer:=0;
begin
  if jsonb_typeof(boxes) is distinct from 'array' or jsonb_typeof(lines) is distinct from 'array'
    or boxes='[]' or lines='[]' then
    raise exception 'Informe caixas e itens da remessa' using errcode='22023';
  end if;
  for b in select value from jsonb_array_elements(boxes) loop
    if jsonb_typeof(b)<>'object' or b-array['code','weight','length','width','height']<>'{}'
      or jsonb_typeof(b->'code') is distinct from 'string' or b->>'code' !~ '^[^[:space:]](.*[^[:space:]])?$'
      or exists(select from unnest(array['weight','length','width','height']) field
        where jsonb_typeof(b->field) is distinct from 'number' or (b->field)<='0'::jsonb) then
      raise exception 'Código, peso ou medidas de caixa inválidos' using errcode='22023';
    end if;
  end loop;
  if exists(select from jsonb_array_elements(boxes) x group by x->>'code' having count(*)>1)
    or exists(select from jsonb_array_elements(lines) x group by x->>'id',x->>'box' having count(*)>1) then
    raise exception 'Caixa ou linha duplicada' using errcode='22023';
  end if;
  for l in select value from jsonb_array_elements(lines) loop
    if jsonb_typeof(l)<>'object' or l-array['id','box','qty','checked','received']<>'{}'
      or jsonb_typeof(l->'id') is distinct from 'string' or l->>'id' !~ '^[^:[:space:]]+:[^:[:space:]]*$'
      or jsonb_typeof(l->'box') is distinct from 'string'
      or not exists(select from jsonb_array_elements(boxes) x where x->'code'=l->'box')
      or jsonb_typeof(l->'qty') is distinct from 'number' or l->>'qty' !~ '^[1-9][0-9]*$'
      or l->'qty'>'2147483647'::jsonb or coalesce(l->'checked','0')<>'0' or coalesce(l->'received','0')<>'0' then
      raise exception 'Item, caixa ou quantidade inválida' using errcode='22023';
    end if;
    pos:=pos+1;
    insert into ml_private.full_shipment_lines(org,account,shipment,item,box,position,qty)
      values(s.org,s.account,s.id,l->>'id',l->>'box',pos,(l->>'qty')::integer);
  end loop;
  if exists(select from jsonb_array_elements(boxes) x where not exists(
    select from ml_private.full_shipment_lines lne where (lne.org,lne.account,lne.shipment,lne.box)
      =(s.org,s.account,s.id,x->>'code'))) then
    raise exception 'Caixa sem itens' using errcode='22023';
  end if;
end $$;

-- Quantities are absolute per item AND box. A stale snapshot must never undo a receipt.
create function ml_private.full_receive(s ml_private.full_shipments,lines jsonb) returns boolean
language plpgsql set search_path='' as $$
declare l jsonb; changed boolean:=false; current_qty integer;
begin
  if jsonb_typeof(lines) is distinct from 'array' or exists(
    select from jsonb_array_elements(lines) x group by x->>'id',x->>'box' having count(*)>1
  ) then raise exception 'Linhas de recebimento inválidas' using errcode='22023'; end if;
  for l in select value from jsonb_array_elements(lines) loop
    if jsonb_typeof(l)<>'object' or l-array['id','box','qty','checked','received']<>'{}'
      or jsonb_typeof(l->'id') is distinct from 'string' or jsonb_typeof(l->'box') is distinct from 'string'
      or jsonb_typeof(l->'received') is distinct from 'number' or l->>'received' !~ '^(0|[1-9][0-9]*)$' then
      raise exception 'Recebimento inválido' using errcode='22023';
    end if;
    select a.received into current_qty from ml_private.full_shipment_lines a
      where (a.org,a.account,a.shipment,a.item,a.box)=(s.org,s.account,s.id,l->>'id',l->>'box')
        and l->'qty'=to_jsonb(a.qty) and l->'checked'=to_jsonb(a.checked)
        and l->'received' between to_jsonb(a.received) and to_jsonb(a.dispatched);
    if not found then raise exception 'Recebimento divergente da linha ou do acumulado' using errcode='23514'; end if;
    if current_qty<(l->>'received')::integer then
      update ml_private.full_shipment_lines set received=(l->>'received')::integer
        where (org,account,shipment,item,box)=(s.org,s.account,s.id,l->>'id',l->>'box');
      changed:=true;
    end if;
  end loop;
  return changed;
end $$;

create function public.full_shipment_action(org_id uuid,account_id uuid,command text,payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  s ml_private.full_shipments; shipment_id uuid; origin uuid; connected boolean;
  previous text; target text; ref text; destination text; appointment_at text;
  scan_token uuid; prior ml_private.full_events; changed boolean:=false;
  movements jsonb:='[]'; actor_id uuid:=auth.uid();
begin
  perform inventory_private.require_permission($1,'inventory','read');
  perform inventory_private.require_permission($1,'inventory','transfer');
  select a.status='connected' into connected from public.marketplace_accounts a
    where (a.organization_id,a.channel,a.id)=($1,'ML',$2) for share;
  if not found then raise exception 'Conta ML indisponível' using errcode='42501'; end if;
  if command is null or command not in ('create','status','scan') or jsonb_typeof(payload) is distinct from 'object'
    or jsonb_typeof(payload->'id') is distinct from 'string' or not pg_input_is_valid(payload->>'id','uuid')
    or payload - (case command
      when 'create' then array['id','reference','center','appointment','boxes','lines']
      when 'status' then array['id','status','reference','center','appointment','lines']
      else array['id','item','box','token'] end)<>'{}' then
    raise exception 'Comando de remessa inválido' using errcode='22023';
  end if;
  shipment_id:=(payload->>'id')::uuid;
  if command<>'scan' then
    if exists(select from unnest(array['reference','center','appointment']) k
      where payload?k and jsonb_typeof(payload->k)<>'string') then
      raise exception 'Dados de agendamento inválidos' using errcode='22023';
    end if;
    ref:=btrim(payload->>'reference');
    destination:=btrim(payload->>'center');
    appointment_at:=btrim(payload->>'appointment');
  end if;
  if command='create' then
    if not connected or not exists(select from ml_private.accounts a
      where (a.org,a.account)=($1,$2) and not a.recovery for share) then
      raise exception 'Conta ML desconectada' using errcode='42501'; end if;
    insert into ml_private.full_shipments(org,account,id,reference,center,appointment,original)
      values($1,$2,shipment_id,coalesce(ref,''),coalesce(destination,''),coalesce(appointment_at,''),payload)
      on conflict do nothing returning * into s;
    if not found then
      select * into strict s from ml_private.full_shipments where (org,account,id)=($1,$2,shipment_id) for update;
      if s.original<>payload then raise exception 'Id de remessa reutilizado' using errcode='22023'; end if;
      return ml_private.full_shipment_json(s);
    end if;
    perform ml_private.full_pack(s);
  else
    select * into s from ml_private.full_shipments where (org,account,id)=($1,$2,shipment_id) for update;
    if not found then raise exception 'Remessa indisponível nesta conta' using errcode='42501'; end if;
    previous:=s.status;
  end if;

  if command='scan' then
    if jsonb_typeof(payload->'token') is distinct from 'string' or not pg_input_is_valid(payload->>'token','uuid')
      or jsonb_typeof(payload->'item') is distinct from 'string' or jsonb_typeof(payload->'box') is distinct from 'string' then
      raise exception 'Leitura inválida' using errcode='22023';
    end if;
    scan_token:=(payload->>'token')::uuid;
    select * into prior from ml_private.full_events where (org,account,token)=($1,$2,scan_token);
    if found then
      if (prior.shipment,prior.item,prior.box,prior.actor) is distinct from
        (s.id,payload->>'item',payload->>'box',actor_id) then
        raise exception 'Token de leitura reutilizado' using errcode='22023';
      end if;
      return ml_private.full_shipment_json(s);
    end if;
    if previous not in ('preparing','awaiting','scheduled') then
      raise exception 'Remessa fora da conferência' using errcode='23514';
    end if;
    update ml_private.full_shipment_lines set checked=checked+1
      where (org,account,shipment,item,box)=($1,$2,s.id,payload->>'item',payload->>'box') and checked<qty;
    if not found then raise exception 'Item fora da caixa ou conferência completa' using errcode='23514'; end if;
  elsif command='status' then
    target:=payload->>'status';
    if target is null or not (previous=target
      or target='cancelled' and previous in ('draft','preparing','awaiting','scheduled','ready')
      or (previous,target) in (('draft','preparing'),('preparing','awaiting'),('awaiting','scheduled'),
        ('scheduled','ready'),('ready','transit'),('transit','received'),('received','checking'),
        ('checking','finished'),('checking','discrepancy'),('discrepancy','checking'),('discrepancy','finished'))) then
      raise exception 'Transição FULL inválida' using errcode='23514';
    end if;
    ref:=coalesce(ref,s.reference);
    destination:=coalesce(destination,s.center);
    appointment_at:=coalesce(appointment_at,s.appointment);
    if (ref,destination,appointment_at) is distinct from (s.reference,s.center,s.appointment) then
      if previous in ('transit','received','checking','discrepancy','finished','cancelled') then
        raise exception 'Agendamento encerrado' using errcode='23514';
      end if;
      changed:=true;
    end if;
    if target in ('scheduled','ready','transit') and (ref !~ '[^[:space:]]' or destination !~ '[^[:space:]]'
      or appointment_at !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}($|[T ])'
      or not pg_input_is_valid(appointment_at,'timestamptz')) then
      raise exception 'Confirme referência, centro e agendamento do ML' using errcode='23514';
    end if;
    if payload?'lines' then
      if target not in ('received','checking','discrepancy','finished') then
        raise exception 'Recebimento fora de etapa' using errcode='23514';
      end if;
      changed:=ml_private.full_receive(s,payload->'lines') or changed;
    end if;
    if previous=target and not changed then return ml_private.full_shipment_json(s); end if;
    if target in ('ready','transit') and exists(select from ml_private.full_shipment_lines
      where (org,account,shipment)=($1,$2,s.id) and checked<>qty) then
      raise exception 'Conferência incompleta' using errcode='23514';
    end if;
    if target in ('finished','discrepancy') then
      perform from ml_private.full_shipment_lines where (org,account,shipment)=($1,$2,s.id) and received<>qty;
      if (target='finished' and found) or (target='discrepancy' and not found) then
        raise exception 'Situação incompatível com o recebimento' using errcode='23514';
      end if;
    end if;

    if target in ('preparing','scheduled','ready','transit') and previous<>target then
      select a.warehouse into origin from ml_private.accounts a
        where (a.org,a.account)=($1,$2) and not a.recovery for share;
      if not connected or origin is null or (s.warehouse is not null and origin<>s.warehouse) then
        raise exception 'Conta desconectada ou depósito de origem inválido' using errcode='23514';
      end if;
      s.warehouse:=origin;
      perform ml_private.full_validate_items(s);
    end if;
    if previous='draft' and target='preparing' then
      movements:=ml_private.full_move(s,'reserve');
    elsif previous='ready' and target='transit' then
      movements:=ml_private.full_move(s,'capture');
      update ml_private.full_shipment_lines set dispatched=qty where (org,account,shipment)=($1,$2,s.id);
    elsif target='cancelled' and previous not in ('draft','cancelled') then
      movements:=ml_private.full_move(s,'release');
    end if;
    update ml_private.full_shipments set status=target,reference=ref,center=destination,
      appointment=appointment_at,warehouse=s.warehouse where (org,account,id)=($1,$2,s.id) returning * into s;
  end if;

  insert into ml_private.full_events(org,account,shipment,actor,status,token,item,box)
    values($1,$2,s.id,actor_id,s.status,scan_token,payload->>'item',payload->>'box');
  insert into public.organization_audit_log(organization_id,actor_id,action,details)
    values($1,actor_id,'full.shipment.'||command,jsonb_build_object('account_id',$2,'shipment_id',s.id,
      'warehouse_id',s.warehouse,'from',previous,'to',s.status,'movements',movements,'payload',payload));
  return ml_private.full_shipment_json(s);
end $$;

revoke all on function ml_private.full_shipment_json(ml_private.full_shipments),
  ml_private.full_validate_items(ml_private.full_shipments),ml_private.full_move(ml_private.full_shipments,text),
  ml_private.full_pack(ml_private.full_shipments),ml_private.full_receive(ml_private.full_shipments,jsonb),
  public.full_shipments(uuid,uuid),public.full_shipment_action(uuid,uuid,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.full_shipments(uuid,uuid),public.full_shipment_action(uuid,uuid,text,jsonb)
  to authenticated;
