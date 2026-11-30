-- Critical catalog writes now go through audited RPCs. Legacy policies remain for old rows,
-- but authenticated clients no longer hold table mutation privileges.
revoke insert,update,delete on public.products,public.variations,public.warehouses from authenticated;
revoke insert(organization_id,name),update(name) on public.products from authenticated;
revoke insert(organization_id,product_id,sku),update(product_id,sku) on public.variations from authenticated;
revoke insert(organization_id,name),update(name) on public.warehouses from authenticated;

-- Existing generated physical columns remain generated. Fresh installs use the plain, lazily
-- synchronized column from the preceding migration. Neither path rewrites stock_balances here.

delete from public.role_permissions where module='inventory' and action in('write','bulk_write');
insert into public.role_permissions(role,module,action) values
  ('manager','inventory','adjust'),('manager','inventory','transfer'),('manager','inventory','receive'),
  ('manager','inventory','reserve'),('manager','inventory','capture'),('manager','inventory','write_off'),
  ('manager','inventory','bulk_write'),
  ('operator','inventory','transfer'),('operator','inventory','receive'),('operator','inventory','reserve')
on conflict do nothing;

create function inventory_private.inventory_action(operation text) returns text
language sql immutable set search_path='' as $$
select case
  when operation in('adjust_in','adjust_out') then 'adjust'
  when operation='transfer' then 'transfer'
  when operation in('receipt','incoming','in_transit','repair') then 'receive'
  when operation in('reserve','release') then 'reserve'
  when operation in('capture','sale') then 'capture'
  when operation='damage' then 'write_off'
end
$$;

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
  return query select * from inventory_private.apply_inventory_command($1,$2,$3,$4,$5,$6,$7,$8,$9,$10);
end $$;

create or replace function inventory_private.change_stock(org uuid,sku_id uuid,location uuid,op text,qty integer,
  key text,why text,unit_cost bigint,source text) returns uuid language plpgsql set search_path='' as $$
declare prior public.stock_movements; balance public.stock_balances; result_id uuid;
  delta_sellable integer:=0; delta_damaged integer:=0; delta_incoming integer:=0; delta_transit integer:=0;
  required_action text:=inventory_private.inventory_action(op);
begin
  if required_action is null or not public.has_permission('inventory',required_action,org) then
    raise exception 'Sem permissão para movimentar estoque' using errcode='42501';
  end if;
  if qty is null or qty<=0 or nullif(btrim(key),'') is null or nullif(btrim(why),'') is null
    or op is null or op not in('receipt','damage','repair','incoming','in_transit')
    or (op='receipt' and (source is null or source not in('purchase','incoming','in_transit') or unit_cost is null or unit_cost<0))
    then raise exception 'Comando inválido' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(3101,hashtext(org::text||key));
  select * into prior from public.stock_movements where organization_id=org and idempotency_key=key;
  if found then
    if row(prior.variation_id,prior.warehouse_id,prior.operation,prior.quantity,prior.reason,prior.actor_id,prior.receipt_source)
       is distinct from row(sku_id,location,op,qty,why,auth.uid(),source)
       or (op='receipt' and prior.cost_minor is distinct from unit_cost) then
      raise exception 'Chave já utilizada para outro comando' using errcode='22023';
    end if;
    return prior.id;
  end if;
  perform pg_advisory_xact_lock(3102,hashtext(org::text||sku_id::text));
  insert into public.stock_balances(organization_id,variation_id,warehouse_id) values(org,sku_id,location) on conflict do nothing;
  case op
    when 'damage' then delta_sellable:=-qty; delta_damaged:=qty;
    when 'repair' then delta_sellable:=qty; delta_damaged:=-qty;
    when 'incoming' then delta_incoming:=qty;
    when 'in_transit' then delta_incoming:=-qty; delta_transit:=qty;
    when 'receipt' then
      delta_sellable:=qty;
      if source='incoming' then delta_incoming:=-qty;
      elsif source='in_transit' then delta_transit:=-qty; end if;
  end case;
  update public.stock_balances b set sellable_physical=b.sellable_physical+delta_sellable,
    damaged=b.damaged+delta_damaged,incoming=b.incoming+delta_incoming,in_transit=b.in_transit+delta_transit,
    average_cost_minor=case when op='receipt' then
      (coalesce(b.physical,b.sellable_physical::bigint+b.damaged)*b.average_cost_minor+qty*unit_cost::numeric)
      /(coalesce(b.physical,b.sellable_physical::bigint+b.damaged)+qty) else b.average_cost_minor end
    where (b.organization_id,b.variation_id,b.warehouse_id)=(org,sku_id,location)
      and b.available::bigint+delta_sellable>=0 and b.damaged::bigint+delta_damaged>=0
      and b.incoming::bigint+delta_incoming>=0 and b.in_transit::bigint+delta_transit>=0
    returning b.* into balance;
  if not found then raise exception 'Saldo insuficiente' using errcode='23514'; end if;
  insert into public.stock_movements(organization_id,variation_id,warehouse_id,operation,quantity,idempotency_key,
    actor_id,reason,new_available,cost_minor,receipt_source)
  values(org,sku_id,location,op,qty,key,auth.uid(),why,balance.available,unit_cost,source) returning id into result_id;
  return result_id;
end $$;

do $$
declare conflicts text;
begin
  select string_agg(format('%s (%s)',organization_id,normalized_name),', ' order by organization_id,normalized_name)
    into conflicts from (
      select organization_id,lower(btrim(name)) normalized_name from public.warehouses
      group by organization_id,lower(btrim(name)) having count(*)>1
    ) duplicate_names;
  if conflicts is not null then
    raise exception 'Depósitos duplicados por nome normalizado: %',conflicts
      using errcode='23505',hint='Renomeie os depósitos conflitantes preservando seus IDs e tente novamente.';
  end if;
end $$;
create unique index warehouses_organization_normalized_name
  on public.warehouses(organization_id,lower(btrim(name)));
create or replace function public.create_stock_warehouse(org_id uuid,warehouse_name text) returns uuid
language plpgsql security definer set search_path='' as $$
declare result uuid; normalized text:=lower(btrim(warehouse_name));
begin
  perform inventory_private.require_permission(org_id,'inventory','transfer');
  if normalized='' then raise exception 'Nome do depósito obrigatório' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(3104,hashtext(org_id::text));
  select w.id into result from public.warehouses w
    where w.organization_id=org_id and lower(btrim(w.name))=normalized order by w.id limit 1;
  if result is null then
    insert into public.warehouses(organization_id,name) values(org_id,btrim(warehouse_name)) returning id into result;
    insert into public.organization_audit_log(organization_id,actor_id,action,details)
      values(org_id,auth.uid(),'inventory.warehouse.create',jsonb_build_object('warehouse_id',result));
  end if;
  return result;
end $$;

create or replace function public.assign_stock_bin(org_id uuid,variation_id uuid,warehouse_id uuid,bin_code text)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform inventory_private.require_permission(org_id,'inventory','transfer');
  if nullif(btrim(bin_code),'') is null or length(bin_code)>120 then
    raise exception 'Endereço inválido' using errcode='22023'; end if;
  insert into public.warehouse_bins values(org_id,warehouse_id,btrim(bin_code)) on conflict do nothing;
  insert into public.sku_locations values(org_id,variation_id,warehouse_id,btrim(bin_code))
    on conflict on constraint sku_locations_pkey do update set bin=excluded.bin;
  insert into public.organization_audit_log(organization_id,actor_id,action,details)
    values(org_id,auth.uid(),'inventory.bin',jsonb_build_object('variation_id',$2,'warehouse_id',$3,'bin',btrim(bin_code)));
end $$;

create or replace function public.save_catalog_item(org_id uuid,item jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare pid uuid; vid uuid; existing_pid uuid; brand_name text; category_name text; supplier_name text;
  component jsonb; cid uuid;
begin
  perform inventory_private.require_permission(org_id,'catalog','write');
  if jsonb_typeof(item) is distinct from 'object' or pg_column_size(item)>65536
    or item-array['product_id','variation_id','produto','sku','ean','marca','descricao','categoria','fornecedor',
      'situacao','peso_g','altura_mm','largura_mm','comprimento_mm','atributos','imagens','componentes',
      'custo_centavos','minimo','reposicao','maximo']<>'{}' then
    raise exception 'Dados do produto inválidos' using errcode='22023';
  end if;
  if item?'product_id' and jsonb_typeof(item->'product_id')<>'string'
    or item?'variation_id' and jsonb_typeof(item->'variation_id')<>'string'
    or item?'atributos' and jsonb_typeof(item->'atributos')<>'object'
    or item?'imagens' and jsonb_typeof(item->'imagens')<>'array'
    or item?'componentes' and jsonb_typeof(item->'componentes')<>'array' then
    raise exception 'Tipos do produto inválidos' using errcode='22023';
  end if;
  pid:=nullif(item->>'product_id','')::uuid;
  vid:=nullif(item->>'variation_id','')::uuid;
  if nullif(btrim(item->>'sku'),'') is null or length(item->>'sku')>120
    or length(coalesce(item->>'produto',''))>200 or length(coalesce(item->>'ean',''))>64
    or length(coalesce(item->>'marca',''))>200 or length(coalesce(item->>'categoria',''))>200
    or length(coalesce(item->>'fornecedor',''))>200 or length(coalesce(item->>'descricao',''))>10000
    or coalesce(item->>'situacao','active') not in('draft','active','archived')
    or item?'atributos' and (select count(*)>50 from jsonb_object_keys(item->'atributos'))
    or item?'atributos' and pg_column_size(item->'atributos')>16384
    or item?'imagens' and jsonb_array_length(item->'imagens')>20
    or item?'componentes' and jsonb_array_length(item->'componentes')>100 then
    raise exception 'Limites do produto excedidos' using errcode='22023';
  end if;
  if item?'imagens' and exists(select from jsonb_array_elements(item->'imagens') image
    where jsonb_typeof(image)<>'string' or length(image#>>'{}')>2048 or image#>>'{}' !~ '^https://[^[:space:]]+$') then
    raise exception 'Imagem inválida' using errcode='22023';
  end if;
  if item?'componentes' and exists(select from jsonb_array_elements(item->'componentes') c
    where jsonb_typeof(c)<>'object' or c-array['sku','quantity']<>'{}'
      or jsonb_typeof(c->'sku')<>'string' or nullif(btrim(c->>'sku'),'') is null or length(c->>'sku')>120
      or jsonb_typeof(c->'quantity')<>'number' or c->>'quantity' !~ '^[1-9][0-9]*$'
      or (c->>'quantity')::numeric>2147483647) then
    raise exception 'Componente inválido' using errcode='22023';
  end if;
  if item?'componentes' and exists(select 1 from jsonb_array_elements(item->'componentes') c
    group by c->>'sku' having count(*)>1) then
    raise exception 'Componente duplicado' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(3103,hashtext(org_id::text));
  if vid is not null then
    select v.product_id into existing_pid from public.variations v where v.organization_id=org_id and v.id=vid for update;
    if not found or pid is not null and pid<>existing_pid then raise exception 'Variação inválida' using errcode='22023'; end if;
    pid:=existing_pid;
  end if;
  if pid is null then
    if nullif(btrim(item->>'produto'),'') is null then raise exception 'Produto obrigatório' using errcode='22023'; end if;
    insert into public.products(organization_id,name) values(org_id,btrim(item->>'produto')) returning id into pid;
  else
    perform from public.products p where p.organization_id=org_id and p.id=pid for update;
    if not found then raise exception 'Produto inválido' using errcode='22023'; end if;
  end if;
  brand_name:=nullif(btrim(item->>'marca'),''); category_name:=nullif(btrim(item->>'categoria'),'');
  supplier_name:=nullif(btrim(item->>'fornecedor'),'');
  if brand_name is not null then insert into public.brands values(org_id,brand_name) on conflict do nothing; end if;
  if category_name is not null then insert into public.categories values(org_id,category_name) on conflict do nothing; end if;
  if supplier_name is not null then insert into public.suppliers values(org_id,supplier_name) on conflict do nothing; end if;
  update public.products set name=coalesce(nullif(btrim(item->>'produto'),''),name),
    brand=case when item?'marca' then brand_name else brand end,description=coalesce(item->>'descricao',description),
    lifecycle=coalesce(item->>'situacao',lifecycle),category=case when item?'categoria' then category_name else category end,
    supplier=case when item?'fornecedor' then supplier_name else supplier end where organization_id=org_id and id=pid;
  if item?'imagens' then
    delete from public.product_images where organization_id=org_id and product_id=pid;
    insert into public.product_images select org_id,pid,ord,url
      from jsonb_array_elements_text(item->'imagens') with ordinality as i(url,ord);
  end if;
  if vid is null then
    insert into public.variations(organization_id,product_id,sku) values(org_id,pid,btrim(item->>'sku')) returning id into vid;
  end if;
  update public.variations set sku=btrim(item->>'sku'),ean=case when item?'ean' then nullif(btrim(item->>'ean'),'') else ean end,
    attributes=coalesce(item->'atributos',attributes),weight_g=case when item?'peso_g' then (item->>'peso_g')::numeric else weight_g end,
    height_mm=case when item?'altura_mm' then (item->>'altura_mm')::numeric else height_mm end,
    width_mm=case when item?'largura_mm' then (item->>'largura_mm')::numeric else width_mm end,
    length_mm=case when item?'comprimento_mm' then (item->>'comprimento_mm')::numeric else length_mm end,
    cost_minor=coalesce((item->>'custo_centavos')::bigint,cost_minor),minimum_stock=coalesce((item->>'minimo')::integer,minimum_stock),
    reorder_point=coalesce((item->>'reposicao')::integer,reorder_point),maximum_stock=coalesce((item->>'maximo')::integer,maximum_stock)
    where id=vid and organization_id=org_id;
  if item?'componentes' then
    perform pg_advisory_xact_lock(3102,hashtext(org_id::text||vid::text));
    if jsonb_array_length(item->'componentes')>0 and exists(select from public.stock_balances
      where organization_id=org_id and variation_id=vid
        and (coalesce(physical,sellable_physical::bigint+damaged)>0 or incoming>0 or in_transit>0)) then
      raise exception 'SKU com saldo próprio' using errcode='23514';
    end if;
    delete from public.kit_components where organization_id=org_id and kit_id=vid;
    for component in select value from jsonb_array_elements(item->'componentes') loop
      select id into cid from public.variations where organization_id=org_id and sku=component->>'sku';
      if not found then raise exception 'Componente desconhecido' using errcode='22023'; end if;
      insert into public.kit_components values(org_id,vid,cid,(component->>'quantity')::integer);
    end loop;
    if exists(with recursive descendants(id) as(
      select component_id from public.kit_components where organization_id=org_id and kit_id=vid
      union select k.component_id from descendants d join public.kit_components k on k.kit_id=d.id and k.organization_id=org_id
    ) select from descendants where id=vid) then raise exception 'Ciclo no kit' using errcode='23514'; end if;
  end if;
  insert into public.organization_audit_log(organization_id,actor_id,action,details)
    values(org_id,auth.uid(),'catalog.save',jsonb_build_object('variation_id',vid,'lifecycle',(select lifecycle from public.products where id=pid)));
  return vid;
end $$;

create or replace function inventory_private.import_rows(org uuid,rows jsonb,preview_only boolean) returns jsonb
language plpgsql set search_path='' as $$
declare item jsonb; line integer:=1; affected integer:=0; errors jsonb:='[]'; signatures text[]:='{}';
  previous jsonb; field text; message text; seen text[]:='{}'; group_name text; group_position integer;
  group_names text[]:='{}'; group_products uuid[]:='{}'; group_product_names text[]:='{}'; saved uuid; saved_product uuid;
begin
  if jsonb_typeof(rows) is distinct from 'array' or jsonb_array_length(rows) not between 1 and 5000 or pg_column_size(rows)>8000000 then
    raise exception 'Envie de 1 a 5.000 linhas (até 8 MB)' using errcode='22023';
  end if;
  begin
    for item in select value from jsonb_array_elements(rows) loop
      line:=line+1;
      begin
        if nullif(btrim(item->>'produto'),'') is null then raise exception 'Produto obrigatório' using errcode='22023'; end if;
        if nullif(btrim(item->>'sku'),'') is null then raise exception 'SKU obrigatório' using errcode='22023'; end if;
        if btrim(item->>'sku')=any(seen) then raise exception 'SKU repetido no arquivo' using errcode='22023'; end if;
        seen:=array_append(seen,btrim(item->>'sku'));
        if item-array['produto','sku','ean','descricao','marca','categoria','fornecedor','situacao','peso_g','altura_mm',
          'largura_mm','comprimento_mm','atributos','imagens','componentes','custo_centavos','minimo','reposicao','maximo','grupo']<>'{}' then
          raise exception 'Coluna desconhecida' using errcode='22023';
        end if;
        foreach field in array array['atributos','imagens','componentes'] loop
          if jsonb_typeof(item->field)='string' then item:=jsonb_set(item,array[field],(item->>field)::jsonb); end if;
        end loop;
        foreach field in array array['peso_g','altura_mm','largura_mm','comprimento_mm'] loop
          if item->>field='' then item:=jsonb_set(item,array[field],'null'); end if;
        end loop;
        select to_jsonb(c) into previous from public.catalog_items c where c.organization_id=org and c.sku=btrim(item->>'sku');
        signatures:=array_append(signatures,md5(coalesce((previous-array['variation_id','product_id'])::text,'')));
        if previous is not null then item:=item||jsonb_build_object('variation_id',previous->'variation_id'); end if;
        group_name:=nullif(btrim(item->>'grupo'),'');
        if group_name is not null and previous is null then
          group_position:=array_position(group_names,group_name);
          if group_position is not null then
            if group_product_names[group_position]<>btrim(item->>'produto') then
              raise exception 'O grupo deve usar o mesmo nome de produto' using errcode='22023';
            end if;
            item:=item||jsonb_build_object('product_id',group_products[group_position]);
          end if;
        end if;
        saved:=public.save_catalog_item(org,item-'grupo');
        if group_name is not null and previous is null and group_position is null then
          select product_id into saved_product from public.variations where id=saved;
          group_names:=array_append(group_names,group_name); group_products:=array_append(group_products,saved_product);
          group_product_names:=array_append(group_product_names,btrim(item->>'produto'));
        end if;
        affected:=affected+1; group_position:=null;
      exception when integrity_constraint_violation or data_exception then
        get stacked diagnostics message=message_text;
        errors:=errors||jsonb_build_array(jsonb_build_object('line',line,'message',case sqlstate
          when '23505' then 'SKU, EAN ou componente duplicado' when '23514' then 'Verifique os limites, imagens e componentes'
          when '22P02' then 'Valor numérico ou JSON inválido' else message end));
      end;
    end loop;
    if preview_only then raise exception using errcode='P3001',message='Rollback preview'; end if;
  exception when sqlstate 'P3001' then null;
  end;
  return jsonb_build_object('affected',affected,'errors',errors,'signature',md5(array_to_string(signatures,',')),'grouping','grupo');
end $$;

create or replace view public.replenishment with(security_invoker=true) as
select v.organization_id,v.id variation_id,v.sku,w.id warehouse_id,s.available,
  v.minimum_stock,v.reorder_point,v.maximum_stock,
  greatest(0,v.maximum_stock::bigint-s.available-coalesce(b.incoming,0)-coalesce(b.in_transit,0)) suggested
from public.variations v join public.warehouses w using(organization_id)
left join public.stock_balances b on (b.organization_id,b.variation_id,b.warehouse_id)=(v.organization_id,v.id,w.id)
cross join lateral(select public.sku_available(v.organization_id,v.id,w.id) available) s
where v.maximum_stock>0 and s.available<=v.reorder_point
  and not exists(select from public.kit_components k where k.organization_id=v.organization_id and k.kit_id=v.id);

create table public.order_inventory_allocations(
  organization_id uuid not null,order_id uuid not null,variation_id uuid not null,warehouse_id uuid not null,
  quantity integer not null check(quantity>0),reservation_id uuid,
  primary key(order_id,variation_id,warehouse_id),
  foreign key(organization_id,order_id) references public.orders(organization_id,id) on delete cascade,
  foreign key(organization_id,variation_id) references public.variations(organization_id,id),
  foreign key(organization_id,warehouse_id) references public.warehouses(organization_id,id),
  foreign key(organization_id,reservation_id) references public.stock_reservations(organization_id,id)
);
create index order_inventory_allocations_reservation on public.order_inventory_allocations(reservation_id)
  where reservation_id is not null;
alter table public.order_inventory_allocations enable row level security;
revoke all on public.order_inventory_allocations from public,anon,authenticated,service_role;
grant select on public.order_inventory_allocations to authenticated;
grant select,insert,update,delete on public.order_inventory_allocations to service_role;
create policy organization_read on public.order_inventory_allocations for select to authenticated using(
  organization_id in(select organization_id from public.organization_members));

create function inventory_private.ensure_order_allocations(org uuid,ordered uuid) returns void
language plpgsql set search_path='' as $$
begin
  if exists(select from public.order_inventory_allocations where order_id=ordered) then return; end if;
  if exists(with recursive expanded(variation_id,warehouse_id,quantity) as(
    select i.variation_id,i.warehouse_id,i.quantity::bigint from public.order_items i where i.order_id=ordered
    union all select k.component_id,e.warehouse_id,e.quantity*k.quantity
      from expanded e join public.kit_components k on k.organization_id=org and k.kit_id=e.variation_id
  ) select from expanded e where not exists(select from public.kit_components k
      where k.organization_id=org and k.kit_id=e.variation_id)
    group by e.variation_id,e.warehouse_id having sum(e.quantity)>2147483647) then
    raise exception 'Quantidade expandida do kit excede o limite' using errcode='22023';
  end if;
  with recursive expanded(variation_id,warehouse_id,quantity) as(
    select i.variation_id,i.warehouse_id,i.quantity::bigint from public.order_items i where i.order_id=ordered
    union all select k.component_id,e.warehouse_id,e.quantity*k.quantity
      from expanded e join public.kit_components k on k.organization_id=org and k.kit_id=e.variation_id
  ),leaves as(
    select e.variation_id,e.warehouse_id,sum(e.quantity)::integer quantity
    from expanded e where not exists(select from public.kit_components k
      where k.organization_id=org and k.kit_id=e.variation_id)
    group by e.variation_id,e.warehouse_id
  )
  insert into public.order_inventory_allocations(organization_id,order_id,variation_id,warehouse_id,quantity,reservation_id)
  select org,ordered,l.variation_id,l.warehouse_id,l.quantity,
    case when count(i.*)=1 then (array_agg(i.reservation_id))[1] end
  from leaves l left join public.order_items i on i.order_id=ordered and i.variation_id=l.variation_id and i.warehouse_id=l.warehouse_id
  group by l.variation_id,l.warehouse_id,l.quantity;
end $$;

insert into public.order_inventory_allocations(organization_id,order_id,variation_id,warehouse_id,quantity,reservation_id)
select organization_id,order_id,variation_id,warehouse_id,quantity,reservation_id from public.order_items
on conflict do nothing;

create or replace function public.apply_order_event(org_id uuid,channel text,external_order_id text,
  event_id text,status text,items jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare oid uuid; previous public.order_status; target public.order_status:=status::public.order_status;
  prior public.order_events; line public.order_inventory_allocations; op text; movement uuid; stored jsonb;
  required_action text;
begin
  if not public.has_permission('orders','write',org_id) then
    raise exception 'Sem permissão para alterar pedidos' using errcode='42501'; end if;
  if nullif(btrim(channel),'') is null or nullif(btrim(external_order_id),'') is null
    or nullif(btrim(event_id),'') is null or status is null then raise exception 'Evento inválido' using errcode='22023'; end if;
  if target='cancelled_before_dispatch' and not exists(select from public.organization_members m
    where m.organization_id=$1 and m.user_id=auth.uid() and m.role='owner' for share) then
    raise exception 'Confirmação de expedição exige proprietário' using errcode='42501'; end if;
  insert into public.orders(organization_id,channel,external_order_id,status) values($1,$2,$3,target)
    on conflict on constraint orders_organization_id_channel_external_order_id_key do nothing returning id into oid;
  if oid is null then
    select o.id,o.status into strict oid,previous from public.orders o
      where o.organization_id=$1 and o.channel=$2 and o.external_order_id=$3 for update;
    select e.* into prior from public.order_events e where e.order_id=oid and e.event_id=$4;
    if found then
      if prior.status::text<>$5 or prior.items is distinct from $6 then
        raise exception 'Evento repetido com dados diferentes' using errcode='22023'; end if;
      return oid;
    end if;
  end if;
  if jsonb_typeof(items) is distinct from 'array' or exists(select from jsonb_array_elements(items) x(item)
    where jsonb_typeof(item)<>'object' or jsonb_typeof(item->'variation_id') is distinct from 'string'
      or jsonb_typeof(item->'warehouse_id') is distinct from 'string' or jsonb_typeof(item->'quantity') is distinct from 'number'
      or item->>'quantity' !~ '^[1-9][0-9]*$' or item-array['variation_id','warehouse_id','quantity']<>'{}') then
    raise exception 'Item de pedido inválido' using errcode='22023'; end if;
  if previous is null and target in('pending','paid') then
    if items='[]' then raise exception 'Pedido sem itens' using errcode='22023'; end if;
    insert into public.order_items(organization_id,order_id,variation_id,warehouse_id,quantity)
      select $1,oid,i.* from jsonb_to_recordset(items) i(variation_id uuid,warehouse_id uuid,quantity integer);
    op:=case target when 'pending' then 'reserve' else 'sale' end;
  else
    if items<>'[]' then
      select jsonb_agg(jsonb_build_object('variation_id',i.variation_id,'warehouse_id',i.warehouse_id,'quantity',i.quantity))
        into stored from public.order_items i where i.order_id=oid;
      if stored is null or jsonb_array_length(items)<>jsonb_array_length(stored) or not(items@>stored and stored@>items) then
        raise exception 'Itens diferentes do pedido' using errcode='22023'; end if;
    end if;
    case
      when previous=target then null;
      when previous='pending' and target='paid' then op:='capture';
      when previous='pending' and target='cancelled' then op:='release';
      when previous in('paid','cancellation_review') and target='cancelled' then target:='cancellation_review';
      when previous in('paid','cancellation_review') and target='cancelled_before_dispatch' then op:='adjust_in';
      when previous='cancelled_before_dispatch' and target='cancelled' then target:=previous;
      when previous='cancellation_review' and target='shipped' then target:='return_requested';
      when previous='paid' and target='shipped' then null;
      when previous in('shipped','return_requested') and target in('cancelled','return_requested') then target:='return_requested';
      when previous in('shipped','return_requested') and target='return_received' then null;
      when previous='return_received' and target='return_sellable' then op:='adjust_in';
      when previous='return_received' and target='return_unsellable' then null;
      else
        raise exception 'Transição de pedido inválida' using errcode='22023';
    end case;
  end if;
  if op is not null then
    required_action:=inventory_private.inventory_action(op);
    if required_action is null or not public.has_permission('inventory',required_action,org_id) then
      raise exception 'Sem permissão para movimentar estoque' using errcode='42501'; end if;
    perform inventory_private.ensure_order_allocations(org_id,oid);
    for line in select a.* from public.order_inventory_allocations a where a.order_id=oid
      order by a.variation_id,a.warehouse_id loop
      select c.movement_id into movement from inventory_private.apply_inventory_command($1,line.variation_id,
        line.warehouse_id,op,line.quantity,jsonb_build_array('order',oid,$4,line.variation_id,line.warehouse_id)::text,
        auth.uid(),'Pedido '||$3,null,case when op in('capture','release') then line.reservation_id end)c;
      if op='reserve' then
        update public.order_inventory_allocations set reservation_id=movement where order_id=oid
          and variation_id=line.variation_id and warehouse_id=line.warehouse_id;
        update public.order_items set reservation_id=movement where order_id=oid and variation_id=line.variation_id
          and warehouse_id=line.warehouse_id;
      end if;
    end loop;
  end if;
  insert into public.order_events(organization_id,order_id,event_id,status,items,actor_id)
    values($1,oid,$4,$5::public.order_status,$6,auth.uid());
  update public.orders set status=target where id=oid;
  return oid;
end $$;

revoke all on function inventory_private.inventory_action(text),inventory_private.ensure_order_allocations(uuid,uuid)
  from public,anon,authenticated,service_role;
