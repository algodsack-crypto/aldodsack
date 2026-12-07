create table ml_private.stock_products(
  org uuid not null,channel text not null default 'ML' check(channel='ML'),account uuid not null,
  external_listing_id text not null,external_variation_id text not null,
  product text not null check(product~'^MLBU[0-9]+$'),store text not null,node text not null,
  primary key(org,account,external_listing_id,external_variation_id),
  foreign key(org,account,store,node) references ml_private.locations(org,account,store,node) on delete cascade,
  foreign key(org,account) references ml_private.accounts(org,account) on delete cascade,
  foreign key(org,channel,account,external_listing_id,external_variation_id)
    references public.listing_mappings(organization_id,channel,account_id,external_listing_id,external_variation_id) on delete cascade
);
revoke all on ml_private.stock_products from public,anon,authenticated,service_role;

create function ml_private.save_stock_location(p_org uuid,p_account uuid,p_warehouse uuid,p_store text,p_node text,p_eligible_mappings jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare configured ml_private.accounts;invalid integer;queued integer;
begin
  if nullif(btrim(p_store),'') is null or nullif(btrim(p_node),'') is null
    or jsonb_typeof(p_eligible_mappings) is distinct from 'array' or jsonb_array_length(p_eligible_mappings)=0 then
    raise exception 'Mapeamento inválido' using errcode='22023';
  end if;
  select * into configured from ml_private.accounts a where a.org=p_org and a.account=p_account for update;
  if configured.account is null or configured.warehouse is not null and configured.warehouse<>p_warehouse
    or not exists(select from public.warehouses w where(w.organization_id,w.id)=(p_org,p_warehouse)) then
    raise exception 'Depósito inválido' using errcode='22023';
  end if;
  if exists(select from jsonb_array_elements(p_eligible_mappings) value
    where jsonb_typeof(value)<>'object' or value-array['listing','variation','product']<>'{}'
      or coalesce(value->>'listing','')!~'^MLB[0-9]+$' or coalesce(value->>'product','')!~'^MLBU[0-9]+$'
      or jsonb_typeof(value->'variation') is distinct from 'string') then
    raise exception 'Anúncios inválidos' using errcode='22023';
  end if;
  select count(*) into invalid from jsonb_to_recordset(p_eligible_mappings) e(listing text,variation text,product text)
    left join public.listing_mappings m on(m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id)=
      (p_org,'ML',p_account,e.listing,e.variation)
    where m.variation_id is null;
  if invalid>0 then raise exception 'Anúncio fora da conta' using errcode='22023';end if;
  update ml_private.accounts set warehouse=p_warehouse where org=p_org and account=p_account and warehouse is null;
  delete from ml_private.locations where org=p_org and account=p_account;
  insert into ml_private.locations values(p_org,p_account,btrim(p_store),btrim(p_node),p_warehouse);
  insert into ml_private.stock_products(org,account,external_listing_id,external_variation_id,product,store,node)
  select p_org,p_account,e.listing,e.variation,e.product,btrim(p_store),btrim(p_node)
    from jsonb_to_recordset(p_eligible_mappings)e(listing text,variation text,product text);
  insert into public.sync_jobs(organization_id,job_kind,channel,account_id,external_listing_id,
    external_variation_id,variation_id,source_outbox_version,source_version,desired_quantity,payload,
    idempotency_key,status,available_at,priority)
  select m.organization_id,'reconcile','ML',m.account_id,m.external_listing_id,m.external_variation_id,m.variation_id,
    o.version,o.version,coalesce(b.available,0),jsonb_build_object('source_created_at',o.created_at,'product',e.product),
    concat('warehouse-map:',p_org,':',p_account,':',m.external_listing_id,':',m.external_variation_id),
    'pending',clock_timestamp(),1000
  from ml_private.stock_products e
  join public.listing_mappings m on(m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id)=
    (e.org,'ML',e.account,e.external_listing_id,e.external_variation_id)
  join lateral(select source.version,source.created_at from public.inventory_outbox source
    where source.organization_id=p_org and(source.payload->>'variation_id')::uuid=m.variation_id
    order by source.version desc limit 1)o on true
  left join public.stock_balances b on(b.organization_id,b.variation_id,b.warehouse_id)=(p_org,m.variation_id,p_warehouse)
  where(e.org,e.account,e.store,e.node)=(p_org,p_account,btrim(p_store),btrim(p_node))
  on conflict(idempotency_key) where idempotency_key is not null do update set
    source_outbox_version=excluded.source_outbox_version,source_version=excluded.source_version,
    desired_quantity=excluded.desired_quantity,payload=excluded.payload,priority=1000,attempt=0,
    status=case when public.sync_jobs.status in('leased','processing') then public.sync_jobs.status else 'pending' end,
    available_at=clock_timestamp(),last_error_code=null,last_error_message=null,updated_at=clock_timestamp();
  get diagnostics queued=row_count;
  return queued;
end $$;

revoke all on function ml_private.save_stock_location(uuid,uuid,uuid,text,text,jsonb) from public,anon,authenticated,service_role;

create function sync_private.job_stock_quantity(job public.sync_jobs)returns integer
language plpgsql stable set search_path='' as $$
declare quantity integer;
begin
  if job.channel='ML' then
    select coalesce(balance.available,0) into quantity from ml_private.stock_products product
      join ml_private.locations location on(location.org,location.account,location.store,location.node)=
        (product.org,product.account,product.store,product.node)
      left join public.stock_balances balance on(balance.organization_id,balance.variation_id,balance.warehouse_id)=
        (product.org,job.variation_id,location.warehouse)
      where(product.org,product.account,product.external_listing_id,product.external_variation_id)=
        (job.organization_id,job.account_id,job.external_listing_id,job.external_variation_id);
    if quantity is null then raise exception 'Depósito não mapeado' using errcode='22023';end if;
    return quantity;
  end if;
  select coalesce(sum(balance.available),0)::integer into quantity from public.stock_balances balance
    where(balance.organization_id,balance.variation_id)=(job.organization_id,job.variation_id);
  return quantity;
end $$;

create or replace function sync_private.enqueue_latest_stock_write(source_job public.sync_jobs,generation integer,reason text)
returns uuid language plpgsql set search_path='' as $$
declare latest public.inventory_outbox;quantity integer;queued uuid;key text;
begin
  select * into latest from public.inventory_outbox o where o.organization_id=source_job.organization_id
    and(o.payload->>'variation_id')::uuid=source_job.variation_id order by o.version desc limit 1;
  if latest.version is null then return null;end if;
  quantity:=sync_private.job_stock_quantity(source_job);
  key:=concat('compensate:',source_job.id,':',generation,':',latest.version,':',reason);
  insert into public.sync_jobs(organization_id,job_kind,channel,account_id,external_listing_id,
    external_variation_id,variation_id,source_outbox_version,source_version,desired_quantity,payload,
    idempotency_key,status,available_at,priority)
  values(source_job.organization_id,'stock_write',source_job.channel,source_job.account_id,
    source_job.external_listing_id,source_job.external_variation_id,source_job.variation_id,latest.version,
    latest.version,quantity,jsonb_build_object('source_created_at',latest.created_at,'compensates_job',source_job.id),
    key,'pending',clock_timestamp(),1000)
  on conflict(idempotency_key) where idempotency_key is not null do update set
    desired_quantity=excluded.desired_quantity,source_outbox_version=excluded.source_outbox_version,
    source_version=excluded.source_version,payload=excluded.payload,priority=greatest(public.sync_jobs.priority,1000),
    available_at=clock_timestamp(),status=case when public.sync_jobs.status in('leased','processing')
      then public.sync_jobs.status else 'pending'end,updated_at=clock_timestamp()
  returning id into queued;
  return queued;
end $$;

create or replace function public.resolve_sync_conflict(org_id uuid,conflict_id uuid,resolution text,expected_source_version bigint)
returns void language plpgsql security definer set search_path='' as $$
declare conflict public.sync_conflicts;source_job public.sync_jobs;current_quantity integer;latest_version bigint;delta integer;
  balance record;used integer;sequence integer:=0;target_warehouse uuid;
begin
  if not public.has_permission('sync','resolve',org_id) then raise exception 'Sem permissão' using errcode='42501';end if;
  if resolution not in('central','external') then raise exception 'Resolução inválida' using errcode='22023';end if;
  select * into conflict from public.sync_conflicts c
    where c.id=conflict_id and c.organization_id=org_id and c.status='open' for update;
  if conflict.id is null then raise exception 'Conflito indisponível' using errcode='22023';end if;
  select * into source_job from public.sync_jobs j where j.id=conflict.job_id and j.organization_id=org_id for update;
  if source_job.id is null then raise exception 'Trabalho de sincronização indisponível' using errcode='22023';end if;
  perform pg_advisory_xact_lock(3102,hashtext(org_id::text||conflict.variation_id::text));
  select o.version into latest_version from public.inventory_outbox o where o.organization_id=org_id
    and (o.payload->>'variation_id')::uuid=conflict.variation_id order by o.version desc limit 1;
  if conflict.source_version is distinct from expected_source_version or latest_version is distinct from expected_source_version then
    raise exception 'Conflito desatualizado' using errcode='40001';end if;
  current_quantity:=sync_private.job_stock_quantity(source_job);
  if resolution='central' then
    update public.sync_jobs set status='pending',attempt=0,desired_quantity=current_quantity,
      source_version=latest_version,source_outbox_version=latest_version,priority=1000,
      available_at=clock_timestamp(),last_error_code=null,last_error_message=null,updated_at=clock_timestamp()
      where id=conflict.job_id;
  elsif current_quantity<>conflict.external_quantity then
    if not public.has_permission('inventory','adjust',org_id) then raise exception 'Sem permissão para ajustar estoque' using errcode='42501';end if;
    delta:=conflict.external_quantity-current_quantity;
    if source_job.channel='ML' then
      select location.warehouse into target_warehouse from ml_private.stock_products product
        join ml_private.locations location on(location.org,location.account,location.store,location.node)=
          (product.org,product.account,product.store,product.node)
        where(product.org,product.account,product.external_listing_id,product.external_variation_id)=
          (source_job.organization_id,source_job.account_id,source_job.external_listing_id,source_job.external_variation_id);
      if target_warehouse is null then raise exception 'Depósito do Mercado Livre não mapeado' using errcode='22023';end if;
      perform 1 from public.stock_balances b where(b.organization_id,b.variation_id,b.warehouse_id)=
        (org_id,conflict.variation_id,target_warehouse) for update;
      if delta>0 then
        perform from inventory_private.apply_inventory_command(org_id,conflict.variation_id,target_warehouse,'adjust_in',delta,
          concat('sync-conflict:',conflict.id,':1'),auth.uid(),'Conflito de sincronização: estoque externo aceito',null,null);
      else
        if coalesce((select b.available from public.stock_balances b where(b.organization_id,b.variation_id,b.warehouse_id)=
          (org_id,conflict.variation_id,target_warehouse)),0)<-delta then
          raise exception 'Estoque disponível insuficiente para aceitar o valor externo' using errcode='23514';end if;
        perform from inventory_private.apply_inventory_command(org_id,conflict.variation_id,target_warehouse,'adjust_out',-delta,
          concat('sync-conflict:',conflict.id,':1'),auth.uid(),'Conflito de sincronização: estoque externo aceito',null,null);
      end if;
    elsif delta>0 then
      select b.warehouse_id into target_warehouse from public.stock_balances b where b.organization_id=org_id
        and b.variation_id=conflict.variation_id order by b.warehouse_id limit 1 for update;
      if target_warehouse is null then raise exception 'SKU sem depósito para ajuste' using errcode='22023';end if;
      perform from inventory_private.apply_inventory_command(org_id,conflict.variation_id,target_warehouse,'adjust_in',delta,
        concat('sync-conflict:',conflict.id,':1'),auth.uid(),'Conflito de sincronização: estoque externo aceito',null,null);
    else
      delta:=-delta;
      for balance in select b.warehouse_id,b.available from public.stock_balances b where b.organization_id=org_id
        and b.variation_id=conflict.variation_id and b.available>0 order by b.available desc,b.warehouse_id for update
      loop
        exit when delta=0;sequence:=sequence+1;used:=least(delta,balance.available);
        perform from inventory_private.apply_inventory_command(org_id,conflict.variation_id,balance.warehouse_id,'adjust_out',used,
          concat('sync-conflict:',conflict.id,':',sequence),auth.uid(),'Conflito de sincronização: estoque externo aceito',null,null);
        delta:=delta-used;
      end loop;
      if delta>0 then raise exception 'Estoque disponível insuficiente para aceitar o valor externo' using errcode='23514';end if;
    end if;
  end if;
  update public.sync_conflicts set status='resolved',resolution=$3,resolved_by=auth.uid(),resolved_at=clock_timestamp()
    where id=conflict.id;
  if resolution='external' then update public.sync_jobs set status='confirmed',confirmed_at=clock_timestamp(),
    observed_quantity=conflict.external_quantity,updated_at=clock_timestamp() where id=conflict.job_id;end if;
  insert into public.organization_audit_log(organization_id,actor_id,action,details)
    values(org_id,auth.uid(),'sync.conflict.resolved',jsonb_build_object('conflict_id',conflict.id,'resolution',resolution,
      'source_version',expected_source_version));
end $$;

create or replace function public.dispatch_inventory_outbox(worker_id text,"limit" integer)
returns setof public.inventory_outbox language plpgsql security definer set search_path='' as $$
declare source public.inventory_outbox;
begin
  if nullif(btrim(worker_id),'') is null or $2 not between 1 and 100 then
    raise exception 'Parâmetros de processamento inválidos' using errcode='22023';
  end if;
  for source in
    with ready as(
      select o.version from public.inventory_outbox o
      where o.dispatch_status='pending' or(o.dispatch_status='leased' and o.dispatch_lease_expires_at<=clock_timestamp())
      order by o.version limit $2 for update skip locked
    )update public.inventory_outbox o set dispatch_status='leased',dispatch_worker=$1,
      dispatch_lease_expires_at=clock_timestamp()+interval '2 minutes',dispatch_attempt=o.dispatch_attempt+1
      from ready where o.version=ready.version returning o.*
  loop
    insert into public.sync_jobs(organization_id,job_kind,channel,account_id,external_listing_id,
      external_variation_id,variation_id,source_outbox_version,source_version,desired_quantity,payload,
      idempotency_key,status,available_at)
    select m.organization_id,'stock_write',m.channel,m.account_id,m.external_listing_id,
      m.external_variation_id,m.variation_id,source.version,source.version,
      case when m.channel='ML' then coalesce(mapped.available,0) else coalesce(central.available,0) end,
      jsonb_build_object('source_created_at',source.created_at,'schema_version',source.schema_version)
        ||case when product.product is null then '{}'::jsonb else jsonb_build_object('product',product.product)end,
      concat('stock:',source.version,':',m.channel,':',m.account_id,':',m.external_listing_id,':',m.external_variation_id),
      'pending',clock_timestamp()
    from public.listing_mappings m join public.marketplace_accounts a
      on(a.organization_id,a.channel,a.id)=(m.organization_id,m.channel,m.account_id)
    left join ml_private.stock_products product on(product.org,product.channel,product.account,
      product.external_listing_id,product.external_variation_id)=(m.organization_id,m.channel,m.account_id,
      m.external_listing_id,m.external_variation_id)
    left join ml_private.locations location on(location.org,location.account,location.store,location.node)=
      (product.org,product.account,product.store,product.node)
    left join public.stock_balances mapped on(mapped.organization_id,mapped.variation_id,mapped.warehouse_id)=
      (m.organization_id,m.variation_id,location.warehouse)
    left join lateral(select sum(balance.available)::integer available from public.stock_balances balance
      where(balance.organization_id,balance.variation_id)=(m.organization_id,m.variation_id))central on true
    where m.organization_id=source.organization_id and m.variation_id=(source.payload->>'variation_id')::uuid
      and a.status='connected' and a.capabilities?'stock.write' and(m.channel<>'ML' or product.product is not null)
    on conflict(idempotency_key) where idempotency_key is not null do nothing;
    update public.inventory_outbox set dispatch_status='dispatched',dispatch_worker=null,
      dispatch_lease_expires_at=null,dispatched_at=clock_timestamp()
      where version=source.version and dispatch_worker=$1;
    return next source;
  end loop;
end $$;

create or replace function public.schedule_sync_reconciliation("limit" integer default 100)
returns integer language plpgsql security definer set search_path='' as $$
declare state sync_private.schedule_cursor;candidate record;processed integer:=0;inserted integer:=0;
begin
  if $1 not between 1 and 1000 then raise exception 'Limite inválido' using errcode='22023';end if;
  select * into state from sync_private.schedule_cursor where singleton for update;
  for candidate in
    select m.*,o.version,o.created_at source_created_at,product.product,
      case when m.channel='ML' then coalesce(mapped.available,0) else coalesce(central.available,0) end quantity
    from public.listing_mappings m join public.marketplace_accounts a
      on(a.organization_id,a.channel,a.id)=(m.organization_id,m.channel,m.account_id)
    join lateral(select io.version,io.created_at from public.inventory_outbox io where io.organization_id=m.organization_id
      and(io.payload->>'variation_id')::uuid=m.variation_id order by io.version desc limit 1)o on true
    left join ml_private.stock_products product on(product.org,product.channel,product.account,
      product.external_listing_id,product.external_variation_id)=(m.organization_id,m.channel,m.account_id,
      m.external_listing_id,m.external_variation_id)
    left join ml_private.locations location on(location.org,location.account,location.store,location.node)=
      (product.org,product.account,product.store,product.node)
    left join public.stock_balances mapped on(mapped.organization_id,mapped.variation_id,mapped.warehouse_id)=
      (m.organization_id,m.variation_id,location.warehouse)
    left join lateral(select sum(balance.available)::integer available from public.stock_balances balance
      where(balance.organization_id,balance.variation_id)=(m.organization_id,m.variation_id))central on true
    where a.status='connected' and a.capabilities?&array['stock.read','stock.write']
      and(m.channel<>'ML' or product.product is not null)
      and(state.organization_id is null or row(m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id)>
        row(state.organization_id,state.channel,state.account_id,state.external_listing_id,state.external_variation_id))
    order by m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id limit $1
  loop
    processed:=processed+1;
    insert into public.sync_jobs(organization_id,job_kind,channel,account_id,external_listing_id,
      external_variation_id,variation_id,source_outbox_version,source_version,desired_quantity,payload,idempotency_key,status)
    values(candidate.organization_id,'reconcile',candidate.channel,candidate.account_id,candidate.external_listing_id,
      candidate.external_variation_id,candidate.variation_id,candidate.version,candidate.version,candidate.quantity,
      jsonb_build_object('source_created_at',candidate.source_created_at)
        ||case when candidate.product is null then '{}'::jsonb else jsonb_build_object('product',candidate.product)end,
      concat('reconcile:',date_trunc('hour',clock_timestamp()),':',candidate.channel,':',candidate.account_id,':',
        candidate.external_listing_id,':',candidate.external_variation_id),'pending')
    on conflict(idempotency_key) where idempotency_key is not null do nothing;
    if found then inserted:=inserted+1;end if;
    update sync_private.schedule_cursor set organization_id=candidate.organization_id,channel=candidate.channel,
      account_id=candidate.account_id,external_listing_id=candidate.external_listing_id,
      external_variation_id=candidate.external_variation_id where singleton;
  end loop;
  if processed<$1 then update sync_private.schedule_cursor set organization_id=null,channel=null,account_id=null,
    external_listing_id=null,external_variation_id=null where singleton;end if;
  return inserted;
end $$;
