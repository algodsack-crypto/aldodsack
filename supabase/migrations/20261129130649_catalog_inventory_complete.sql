-- Defaults populate legacy rows without rewriting identifiers or inventing historical purchase costs.
create table public.categories (
  organization_id uuid not null references public.organizations,
  name text not null check (btrim(name) <> ''), primary key (organization_id,name)
);
create table public.suppliers (
  organization_id uuid not null references public.organizations,
  name text not null check (btrim(name) <> ''), primary key (organization_id,name)
);
create table public.brands (
  organization_id uuid not null references public.organizations,
  name text not null check (btrim(name) <> ''), primary key (organization_id,name)
);
alter table public.products
  add column description text not null default '',
  add column brand text,
  add column category text, add column supplier text,
  add column lifecycle text not null default 'active' check (lifecycle in ('draft','active','archived')),
  add foreign key (organization_id,brand) references public.brands,
  add foreign key (organization_id,category) references public.categories,
  add foreign key (organization_id,supplier) references public.suppliers;
create table public.product_images (
  organization_id uuid not null, product_id uuid not null, position integer not null,
  url text not null check (url ~ '^https://[^[:space:]]+$'),
  primary key (organization_id,product_id,position),
  foreign key (organization_id,product_id) references public.products(organization_id,id) on delete cascade
);
alter table public.variations
  add column ean text check (ean <> '' and ean=btrim(ean)),
  add column attributes jsonb not null default '{}' check (jsonb_typeof(attributes)='object'),
  add column weight_g numeric check (weight_g>=0),
  add column height_mm numeric check (height_mm>=0),
  add column width_mm numeric check (width_mm>=0),
  add column length_mm numeric check (length_mm>=0),
  add column cost_minor bigint not null default 0 check(cost_minor>=0),
  add column minimum_stock integer not null default 0,
  add column reorder_point integer not null default 0,
  add column maximum_stock integer not null default 0,
  add check (0<=minimum_stock and minimum_stock<=reorder_point and reorder_point<=maximum_stock);
create unique index variations_org_ean on public.variations(organization_id,ean) where ean is not null;

create table public.kit_components (
  organization_id uuid not null, kit_id uuid not null, component_id uuid not null,
  quantity integer not null check(quantity>0), primary key(organization_id,kit_id,component_id),
  check(kit_id<>component_id),
  foreign key(organization_id,kit_id) references public.variations(organization_id,id) on delete cascade,
  foreign key(organization_id,component_id) references public.variations(organization_id,id)
);
create index kits_by_component on public.kit_components(organization_id,component_id);
create table public.warehouse_bins (
  organization_id uuid not null, warehouse_id uuid not null, code text not null check (btrim(code)<>''),
  primary key(organization_id,warehouse_id,code),
  foreign key(organization_id,warehouse_id) references public.warehouses(organization_id,id)
);
-- A SKU has one picking address within a warehouse. Quantities stay on the warehouse ledger.
create table public.sku_locations (
  organization_id uuid not null, variation_id uuid not null, warehouse_id uuid not null, bin text not null,
  primary key(organization_id,variation_id,warehouse_id),
  foreign key(organization_id,variation_id) references public.variations(organization_id,id),
  foreign key(organization_id,warehouse_id,bin) references public.warehouse_bins
);

alter table public.stock_balances
  add column damaged integer not null default 0 check(damaged>=0),
  add column incoming integer not null default 0 check(incoming>=0),
  add column in_transit integer not null default 0 check(in_transit>=0),
  add column physical bigint,
  add column average_cost_minor numeric not null default 0 check(average_cost_minor>=0);
create function inventory_private.sync_stock_physical() returns trigger
language plpgsql set search_path='' as $$
begin
  new.physical:=new.sellable_physical::bigint+new.damaged;
  return new;
end $$;
create trigger sync_stock_physical before insert or update of sellable_physical,damaged on public.stock_balances
for each row execute function inventory_private.sync_stock_physical();
alter table public.stock_movements add column cost_minor numeric, add column receipt_source text;
create table public.inventory_outbox (
  version bigint generated always as identity primary key, schema_version integer not null default 1,
  organization_id uuid not null, movement_id uuid not null unique, payload jsonb not null,
  created_at timestamptz not null default now(),
  foreign key(organization_id,movement_id) references public.stock_movements(organization_id,id)
);
create index inventory_outbox_org_version on public.inventory_outbox(organization_id,version);
create index stock_movements_org_history on public.stock_movements(organization_id,created_at desc,id);

create table public.catalog_imports (
  organization_id uuid not null references public.organizations, actor_id uuid not null references auth.users,
  idempotency_key text not null check(btrim(idempotency_key)<>''), rows jsonb not null,
  preview jsonb not null, applied_at timestamptz, created_at timestamptz not null default now(),
  primary key(organization_id,actor_id,idempotency_key)
);

do $$
declare rel text;
begin
  foreach rel in array array['categories','suppliers','brands','product_images','kit_components','warehouse_bins',
    'sku_locations','inventory_outbox','catalog_imports'] loop
    execute format('alter table public.%I enable row level security',rel);
    execute format('revoke all on public.%I from public,anon,authenticated,service_role',rel);
    execute format('grant select,insert,update,delete on public.%I to service_role',rel);
    if rel <> 'catalog_imports' then
      execute format('grant select on public.%I to authenticated',rel);
      execute format('create policy tenant_read on public.%I for select to authenticated using
        (organization_id in (select organization_id from public.organization_members))',rel);
    end if;
  end loop;
end $$;

create function inventory_private.require_permission(org uuid, module text, action text)
returns void language plpgsql set search_path='' as $$
begin
  perform from public.organization_members m where m.organization_id=org and m.user_id=auth.uid() for share;
  if not public.has_permission(module,action,org) then
    raise exception 'Sem permissão' using errcode='42501';
  end if;
end $$;

create view public.catalog_items with(security_invoker=true) as
select v.organization_id,p.id product_id,v.id variation_id,p.name produto,v.sku,v.ean,p.brand marca,
  p.description descricao,p.category categoria,p.supplier fornecedor,p.lifecycle situacao,
  v.weight_g peso_g,v.width_mm largura_mm,v.height_mm altura_mm,v.length_mm comprimento_mm,
  v.attributes atributos,v.cost_minor custo_centavos,v.minimum_stock minimo,
  v.reorder_point reposicao,v.maximum_stock maximo,
  coalesce((select jsonb_agg(i.url order by i.position) from public.product_images i
    where (i.organization_id,i.product_id)=(p.organization_id,p.id)),'[]') imagens,
  coalesce((select jsonb_agg(jsonb_build_object('sku',c.sku,'quantity',k.quantity) order by c.sku)
    from public.kit_components k join public.variations c on c.id=k.component_id
    where (k.organization_id,k.kit_id)=(v.organization_id,v.id)),'[]') componentes
from public.variations v join public.products p on (p.organization_id,p.id)=(v.organization_id,v.product_id);

create function public.save_catalog_item(org_id uuid,item jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare pid uuid := (item->>'product_id')::uuid; vid uuid := (item->>'variation_id')::uuid;
  existing_pid uuid; brand_name text; category_name text; supplier_name text; component jsonb; cid uuid;
begin
  perform inventory_private.require_permission(org_id,'catalog','write');
  perform pg_advisory_xact_lock(3103,hashtext(org_id::text));
  if nullif(btrim(item->>'sku'),'') is null then raise exception 'SKU obrigatório' using errcode='22023'; end if;
  if vid is not null then
    select v.product_id into existing_pid from public.variations v where v.organization_id=org_id and v.id=vid for update;
    if not found or (pid is not null and pid<>existing_pid) then raise exception 'Variação inválida' using errcode='22023'; end if;
    pid := existing_pid;
  end if;
  if pid is null then
    select p.id into pid from public.products p
      where p.organization_id=org_id and p.name=btrim(item->>'produto') order by p.id limit 1;
    if pid is null then
      insert into public.products(organization_id,name) values(org_id,btrim(item->>'produto')) returning id into pid;
    end if;
  else
    perform from public.products p where p.organization_id=org_id and p.id=pid for update;
    if not found then raise exception 'Produto inválido' using errcode='22023'; end if;
  end if;
  brand_name := nullif(btrim(item->>'marca'),'');
  category_name := nullif(btrim(item->>'categoria'),'');
  supplier_name := nullif(btrim(item->>'fornecedor'),'');
  if brand_name is not null then insert into public.brands values(org_id,brand_name) on conflict do nothing; end if;
  if category_name is not null then insert into public.categories values(org_id,category_name) on conflict do nothing; end if;
  if supplier_name is not null then insert into public.suppliers values(org_id,supplier_name) on conflict do nothing; end if;
  update public.products set name=coalesce(btrim(item->>'produto'),name),
    brand=case when item?'marca' then brand_name else brand end,description=coalesce(item->>'descricao',description),
    lifecycle=coalesce(item->>'situacao',lifecycle),
    category=case when item?'categoria' then category_name else category end,
    supplier=case when item?'fornecedor' then supplier_name else supplier end
    where organization_id=org_id and id=pid;
  if item?'imagens' then
    delete from public.product_images where organization_id=org_id and product_id=pid;
    insert into public.product_images select org_id,pid,ord,url
      from jsonb_array_elements_text(item->'imagens') with ordinality as i(url,ord);
  end if;
  if vid is null then
    insert into public.variations(organization_id,product_id,sku) values(org_id,pid,btrim(item->>'sku')) returning id into vid;
  end if;
  update public.variations set sku=btrim(item->>'sku'),
    ean=case when item?'ean' then nullif(btrim(item->>'ean'),'') else ean end,
    attributes=coalesce(item->'atributos',attributes),
    weight_g=case when item?'peso_g' then (item->>'peso_g')::numeric else weight_g end,
    height_mm=case when item?'altura_mm' then (item->>'altura_mm')::numeric else height_mm end,
    width_mm=case when item?'largura_mm' then (item->>'largura_mm')::numeric else width_mm end,
    length_mm=case when item?'comprimento_mm' then (item->>'comprimento_mm')::numeric else length_mm end,
    cost_minor=coalesce((item->>'custo_centavos')::bigint,cost_minor),
    minimum_stock=coalesce((item->>'minimo')::integer,minimum_stock),
    reorder_point=coalesce((item->>'reposicao')::integer,reorder_point),
    maximum_stock=coalesce((item->>'maximo')::integer,maximum_stock)
    where id=vid and organization_id=org_id;
  if item?'componentes' then
    perform pg_advisory_xact_lock(3102,hashtext(org_id::text || vid::text));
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
    if exists(with recursive descendants(id) as (
      select component_id from public.kit_components where organization_id=org_id and kit_id=vid
      union select k.component_id from descendants d join public.kit_components k on k.kit_id=d.id and k.organization_id=org_id
    ) select from descendants where id=vid) then raise exception 'Ciclo no kit' using errcode='23514'; end if;
  end if;
  insert into public.organization_audit_log(organization_id,actor_id,action,details)
    values(org_id,auth.uid(),'catalog.save',jsonb_build_object('variation_id',vid));
  return vid;
end $$;

-- Collapse shared leaves before dividing, so nested kits cannot double-count a component.
create function public.sku_available(org_id uuid,variation_id uuid,warehouse_id uuid) returns integer
language sql stable security invoker set search_path='' as $$
  with recursive requirements(id,units) as (
    select $2,1::numeric union all
    select k.component_id,r.units*k.quantity from requirements r join public.kit_components k
      on k.organization_id=$1 and k.kit_id=r.id
  ), leaves as (
    select id,sum(units) units from requirements r where not exists (
      select from public.kit_components k where k.organization_id=$1 and k.kit_id=r.id
    ) group by id
  )
  select coalesce(min(floor(coalesce(b.available,0)/l.units)),0)::integer from leaves l
    left join public.stock_balances b on (b.organization_id,b.variation_id,b.warehouse_id)=($1,l.id,$3)
$$;

create view public.kit_stock with(security_invoker=true) as
select k.organization_id,k.kit_id variation_id,w.id warehouse_id,
  public.sku_available(k.organization_id,k.kit_id,w.id) available
from (select distinct organization_id,kit_id from public.kit_components) k
join public.warehouses w using(organization_id);

-- Keep the established listing projection while making component stock authoritative for kits.
create or replace view public.listing_stock with(security_invoker=true) as
select l.*,a.name account_name,v.external_variation_id,m.variation_id,i.sku,
  case when m.variation_id is not null then coalesce(b.available,0) end available
from public.listings l
left join public.listing_variations v using(organization_id,channel,account_id,external_listing_id)
left join public.listing_mappings m using
  (organization_id,channel,account_id,external_listing_id,external_variation_id)
join public.marketplace_accounts a on (a.organization_id,a.channel,a.id)=(l.organization_id,l.channel,l.account_id)
left join public.variations i on (i.organization_id,i.id)=(l.organization_id,m.variation_id)
left join lateral (
  select sum(public.sku_available(i.organization_id,i.id,w.id))::bigint available
  from public.warehouses w where w.organization_id=i.organization_id
) b on true;

create view public.replenishment with(security_invoker=true) as
select v.organization_id,v.id variation_id,v.sku,w.id warehouse_id,s.available,
  v.minimum_stock,v.reorder_point,v.maximum_stock,
  greatest(0,v.maximum_stock::bigint-s.available-coalesce(b.incoming,0)-coalesce(b.in_transit,0)) suggested
from public.variations v join public.warehouses w using(organization_id)
left join public.stock_balances b on (b.organization_id,b.variation_id,b.warehouse_id)=(v.organization_id,v.id,w.id)
cross join lateral(select public.sku_available(v.organization_id,v.id,w.id) available) s
where v.maximum_stock>0 and s.available<=v.reorder_point;

create function public.assign_stock_bin(org_id uuid, variation_id uuid, warehouse_id uuid, bin_code text)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform inventory_private.require_permission(org_id,'inventory','write');
  insert into public.warehouse_bins values(org_id,warehouse_id,btrim(bin_code)) on conflict do nothing;
  insert into public.sku_locations values(org_id,variation_id,warehouse_id,btrim(bin_code))
    on conflict on constraint sku_locations_pkey do update set bin=excluded.bin;
  insert into public.organization_audit_log(organization_id,actor_id,action,details)
    values(org_id,auth.uid(),'inventory.bin',jsonb_build_object('variation_id',$2,'warehouse_id',$3,'bin',btrim(bin_code)));
end $$;

create function public.create_stock_warehouse(org_id uuid,warehouse_name text) returns uuid
language plpgsql security definer set search_path='' as $$
declare result uuid;
begin
  perform inventory_private.require_permission(org_id,'inventory','write');
  if nullif(btrim(warehouse_name),'') is null then
    raise exception 'Nome do depósito obrigatório' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(3104,hashtext(org_id::text));
  select w.id into result from public.warehouses w
    where w.organization_id=org_id and w.name=btrim(warehouse_name) order by w.id limit 1;
  if result is null then
    insert into public.warehouses(organization_id,name) values(org_id,btrim(warehouse_name)) returning id into result;
    insert into public.organization_audit_log(organization_id,actor_id,action,details)
      values(org_id,auth.uid(),'inventory.warehouse.create',jsonb_build_object('warehouse_id',result));
  end if;
  return result;
end $$;

-- All writers, including existing order and Edge Function paths, insert one immutable movement.
create function inventory_private.capture_stock_cost() returns trigger
language plpgsql set search_path='' as $$
declare source public.stock_balances; dest public.stock_balances;
begin
  if exists(select from public.kit_components k where k.organization_id=new.organization_id and k.kit_id=new.variation_id) then
    raise exception 'Movimente os componentes do kit' using errcode='23514';
  end if;
  select * into strict source from public.stock_balances where (organization_id,variation_id,warehouse_id)=
    (new.organization_id,new.variation_id,new.warehouse_id);
  if new.operation='adjust_in' and coalesce(source.physical,source.sellable_physical::bigint+source.damaged)=new.quantity
    and source.average_cost_minor=0 then
    select v.cost_minor into source.average_cost_minor from public.variations v where v.id=new.variation_id;
    update public.stock_balances set average_cost_minor=source.average_cost_minor where
      (organization_id,variation_id,warehouse_id)=(source.organization_id,source.variation_id,source.warehouse_id);
  end if;
  new.cost_minor := coalesce(new.cost_minor,source.average_cost_minor);
  if new.operation='transfer' then
    select * into strict dest from public.stock_balances where (organization_id,variation_id,warehouse_id)=
      (new.organization_id,new.variation_id,new.destination_warehouse_id);
    update public.stock_balances set average_cost_minor=
      ((coalesce(dest.physical,dest.sellable_physical::bigint+dest.damaged)-new.quantity)*dest.average_cost_minor
        +new.quantity*new.cost_minor)/coalesce(dest.physical,dest.sellable_physical::bigint+dest.damaged)
      where (organization_id,variation_id,warehouse_id)=(dest.organization_id,dest.variation_id,dest.warehouse_id);
  end if;
  return new;
end $$;
create trigger capture_stock_cost before insert on public.stock_movements for each row execute function inventory_private.capture_stock_cost();

create function inventory_private.emit_stock_event() returns trigger language plpgsql set search_path='' as $$
begin
  insert into public.inventory_outbox(organization_id,movement_id,payload)
    select new.organization_id,new.id,jsonb_build_object('type','inventory.changed','variation_id',new.variation_id,
      'operation',new.operation,'balances',jsonb_agg(to_jsonb(b) order by warehouse_id))
    from public.stock_balances b where b.organization_id=new.organization_id and b.variation_id=new.variation_id
      and b.warehouse_id in (new.warehouse_id,new.destination_warehouse_id);
  return new;
end $$;
create trigger emit_stock_event after insert on public.stock_movements for each row execute function inventory_private.emit_stock_event();

-- Preserve the original API and its reservation/actor checks.
create or replace function public.apply_inventory_command(
  org_id uuid, variation_id uuid, warehouse_id uuid, operation text, quantity integer,
  idempotency_key text, actor_id uuid, reason text default null,
  destination_warehouse_id uuid default null, reservation_id uuid default null
) returns table (movement_id uuid, new_available integer)
language plpgsql security definer set search_path='' as $$
begin
  if actor_id is null or actor_id is distinct from auth.uid()
    or not public.has_permission('inventory','write',org_id) then
    raise exception 'Sem permissão para movimentar estoque' using errcode='42501';
  end if;
  if reservation_id is not null and exists(select from public.order_items i where i.organization_id=$1 and i.reservation_id=$10)
    then raise exception 'Reserva vinculada a pedido' using errcode='42501'; end if;
  return query select * from inventory_private.apply_inventory_command($1,$2,$3,$4,$5,$6,$7,$8,$9,$10);
end $$;

create function public.stock_transfer(org_id uuid,variation_id uuid,warehouse_id uuid,destination_warehouse_id uuid,
  quantity integer,idempotency_key text,reason text) returns uuid
language sql security invoker set search_path='' as $$
  select movement_id from public.apply_inventory_command($1,$2,$3,'transfer',$5,$6,auth.uid(),$7,$4)
$$;

create function inventory_private.change_stock(org uuid,sku_id uuid,location uuid,op text,qty integer,
  key text,why text,unit_cost bigint,source text) returns uuid language plpgsql set search_path='' as $$
declare prior public.stock_movements; balance public.stock_balances; result_id uuid;
  delta_sellable integer := 0; delta_damaged integer := 0; delta_incoming integer := 0; delta_transit integer := 0;
begin
  perform inventory_private.require_permission(org,'inventory','write');
  if qty is null or qty<=0 or nullif(btrim(key),'') is null or nullif(btrim(why),'') is null
    or op is null or op not in ('receipt','damage','repair','incoming','in_transit')
    or (op='receipt' and (source is null or source not in ('purchase','incoming','in_transit') or unit_cost is null or unit_cost<0))
    then raise exception 'Comando inválido' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(3101,hashtext(org::text || key));
  select * into prior from public.stock_movements where organization_id=org and idempotency_key=key;
  if found then
    if row(prior.variation_id,prior.warehouse_id,prior.operation,prior.quantity,prior.reason,prior.actor_id,prior.receipt_source)
        is distinct from row(sku_id,location,op,qty,why,auth.uid(),source)
      or (op='receipt' and prior.cost_minor is distinct from unit_cost)
      then raise exception 'Chave já utilizada para outro comando' using errcode='22023'; end if;
    return prior.id;
  end if;
  perform pg_advisory_xact_lock(3102,hashtext(org::text || sku_id::text));
  insert into public.stock_balances(organization_id,variation_id,warehouse_id) values(org,sku_id,location) on conflict do nothing;
  case op
    when 'damage' then delta_sellable := -qty; delta_damaged := qty;
    when 'repair' then delta_sellable := qty; delta_damaged := -qty;
    when 'incoming' then delta_incoming := qty;
    when 'in_transit' then delta_incoming := -qty; delta_transit := qty;
    when 'receipt' then
      delta_sellable := qty;
      if source='incoming' then delta_incoming := -qty;
      elsif source='in_transit' then delta_transit := -qty; end if;
  end case;
  update public.stock_balances b set sellable_physical=b.sellable_physical+delta_sellable,
    damaged=b.damaged+delta_damaged,incoming=b.incoming+delta_incoming,in_transit=b.in_transit+delta_transit,
    average_cost_minor=case when op='receipt' then
      (coalesce(b.physical,b.sellable_physical::bigint+b.damaged)*b.average_cost_minor+qty*unit_cost::numeric)
      /(coalesce(b.physical,b.sellable_physical::bigint+b.damaged)+qty)
      else b.average_cost_minor end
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
create function public.stock_receipt(org_id uuid,variation_id uuid,warehouse_id uuid,quantity integer,
  unit_cost_minor bigint,receipt_source text,idempotency_key text,reason text) returns uuid
language sql security definer set search_path='' as $$
  select inventory_private.change_stock($1,$2,$3,'receipt',$4,$7,$8,$5,$6)
$$;
create function public.stock_reclassify(org_id uuid,variation_id uuid,warehouse_id uuid,operation text,
  quantity integer,idempotency_key text,reason text) returns uuid language sql security definer set search_path='' as $$
  select inventory_private.change_stock($1,$2,$3,$4,$5,$6,$7,null,null)
$$;

-- Preview uses exactly the same writes and constraints as apply, inside a rolled-back subtransaction.
-- Existing-row signatures bind confirmation to the records seen at preview time.
create function inventory_private.import_rows(org uuid,rows jsonb,preview_only boolean) returns jsonb
language plpgsql set search_path='' as $$
declare item jsonb; line integer := 0; affected integer := 0; errors jsonb := '[]';
  signatures text[] := '{}'; previous jsonb; field text; message text; seen text[] := '{}';
begin
  if jsonb_typeof(rows) is distinct from 'array' or jsonb_array_length(rows) not between 1 and 5000 or pg_column_size(rows)>8000000 then
    raise exception 'Envie de 1 a 5.000 linhas (até 8 MB)' using errcode='22023';
  end if;
  begin
    for item in select value from jsonb_array_elements(rows) loop
      line := line+1;
      begin
        if nullif(btrim(item->>'produto'),'') is null then raise exception 'Produto obrigatório' using errcode='22023'; end if;
        if btrim(item->>'sku')=any(seen) then raise exception 'SKU repetido no arquivo' using errcode='22023'; end if;
        seen := array_append(seen,btrim(item->>'sku'));
        if (item-array['produto','sku','ean','descricao','marca','categoria','fornecedor','situacao','peso_g','altura_mm',
          'largura_mm','comprimento_mm','atributos','imagens','componentes','custo_centavos','minimo','reposicao','maximo']) <> '{}' then
          raise exception 'Coluna desconhecida' using errcode='22023';
        end if;
        foreach field in array array['atributos','imagens','componentes'] loop
          if jsonb_typeof(item->field)='string' then item:=jsonb_set(item,array[field],(item->>field)::jsonb); end if;
        end loop;
        foreach field in array array['peso_g','altura_mm','largura_mm','comprimento_mm'] loop
          if item->>field='' then item:=jsonb_set(item,array[field],'null'); end if;
        end loop;
        select to_jsonb(c) into previous from public.catalog_items c where c.organization_id=org and c.sku=btrim(item->>'sku');
        -- Product/variation IDs generated during a preview are intentionally absent from the digest.
        signatures := array_append(signatures,md5(coalesce((previous-array['variation_id','product_id'])::text,'')));
        if previous is not null then item:=item||jsonb_build_object('variation_id',previous->'variation_id'); end if;
        perform public.save_catalog_item(org,item);
        affected:=affected+1;
      exception when integrity_constraint_violation or data_exception then
        get stacked diagnostics message=message_text;
        errors:=errors||jsonb_build_array(jsonb_build_object('line',line,'message',case sqlstate
          when '23505' then 'SKU, EAN ou componente duplicado'
          when '23514' then 'Verifique os limites, imagens e componentes'
          when '22P02' then 'Valor numérico ou JSON inválido'
          else message end));
      end;
    end loop;
    if preview_only then raise exception using errcode='P3001',message='Rollback preview'; end if;
  exception when sqlstate 'P3001' then null;
  end;
  return jsonb_build_object('affected',affected,'errors',errors,'signature',md5(array_to_string(signatures,',')));
end $$;

create function public.preview_catalog_import(org_id uuid,rows jsonb,idempotency_key text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare prior public.catalog_imports; result jsonb;
begin
  perform inventory_private.require_permission(org_id,'catalog','bulk_write');
  perform pg_advisory_xact_lock(3103,hashtext(org_id::text));
  select * into prior from public.catalog_imports b where b.organization_id=$1 and b.actor_id=auth.uid() and b.idempotency_key=$3;
  if found then
    if prior.rows is distinct from rows then raise exception 'Chave já utilizada' using errcode='22023'; end if;
    return prior.preview;
  end if;
  result:=inventory_private.import_rows(org_id,rows,true);
  insert into public.catalog_imports(organization_id,actor_id,idempotency_key,rows,preview) values($1,auth.uid(),$3,$2,result);
  return result;
end $$;

create function public.apply_catalog_import(org_id uuid,idempotency_key text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare batch public.catalog_imports; result jsonb;
begin
  perform inventory_private.require_permission(org_id,'catalog','bulk_write');
  perform pg_advisory_xact_lock(3103,hashtext(org_id::text));
  select * into batch from public.catalog_imports b where b.organization_id=$1 and b.actor_id=auth.uid() and b.idempotency_key=$2 for update;
  if not found or batch.preview->'errors'<>'[]' then raise exception 'Prévia inválida' using errcode='22023'; end if;
  if batch.applied_at is not null then return batch.preview; end if;
  result:=inventory_private.import_rows(org_id,batch.rows,false);
  if result<>batch.preview then raise exception 'Catálogo alterado. Gere uma nova prévia.' using errcode='22023'; end if;
  update public.catalog_imports b set applied_at=now() where (b.organization_id,b.actor_id,b.idempotency_key)=($1,auth.uid(),$2);
  insert into public.organization_audit_log(organization_id,actor_id,action,details)
    values(org_id,auth.uid(),'catalog.import',jsonb_build_object('key',$2,'affected',result->'affected'));
  return result;
end $$;

revoke all on public.catalog_items,public.kit_stock,public.replenishment from public,anon,authenticated,service_role;
grant select on public.catalog_items,public.kit_stock,public.replenishment to authenticated;
do $$
declare fn regprocedure;
begin
  for fn in select p.oid::regprocedure from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in
    ('save_catalog_item','sku_available','assign_stock_bin','create_stock_warehouse','stock_transfer','stock_receipt','stock_reclassify',
     'preview_catalog_import','apply_catalog_import') loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',fn);
    execute format('grant execute on function %s to authenticated',fn);
  end loop;
end $$;
