-- Canonical production migration version.
create or replace function public.resolve_sync_conflict(org_id uuid,conflict_id uuid,resolution text,
  expected_source_version bigint)
returns void language plpgsql security definer set search_path='' as $$
declare conflict public.sync_conflicts;source_job public.sync_jobs;current_quantity integer;latest_version bigint;
begin
  if not public.has_permission('sync','resolve',org_id) then
    raise exception 'Sem permissão' using errcode='42501';
  end if;
  if resolution<>'central' then
    raise exception 'O estoque central do ERP é a única referência permitida' using errcode='22023';
  end if;
  select * into conflict from public.sync_conflicts c
    where c.id=conflict_id and c.organization_id=org_id and c.status='open' for update;
  if conflict.id is null then
    raise exception 'Conflito indisponível' using errcode='22023';
  end if;
  select * into source_job from public.sync_jobs j
    where j.id=conflict.job_id and j.organization_id=org_id for update;
  if source_job.id is null then
    raise exception 'Trabalho de sincronização indisponível' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(3102,hashtext(org_id::text||conflict.variation_id::text));
  select o.version into latest_version from public.inventory_outbox o
    where o.organization_id=org_id and(o.payload->>'variation_id')::uuid=conflict.variation_id
    order by o.version desc limit 1;
  if conflict.source_version is distinct from expected_source_version
    or latest_version is distinct from expected_source_version then
    raise exception 'Conflito desatualizado' using errcode='40001';
  end if;
  current_quantity:=sync_private.job_stock_quantity(source_job);
  update public.sync_jobs set status='pending',attempt=0,desired_quantity=current_quantity,
    source_version=latest_version,source_outbox_version=latest_version,priority=1000,
    available_at=clock_timestamp(),last_error_code=null,last_error_message=null,updated_at=clock_timestamp()
    where id=conflict.job_id;
  update public.sync_conflicts set status='resolved',resolution='central',resolved_by=auth.uid(),
    resolved_at=clock_timestamp() where id=conflict.id;
  insert into public.organization_audit_log(organization_id,actor_id,action,details)
    values(org_id,auth.uid(),'sync.conflict.resolved',jsonb_build_object('conflict_id',conflict.id,
      'resolution','central','source_version',expected_source_version));
end $$;

insert into public.sync_jobs(organization_id,job_kind,channel,account_id,external_listing_id,
  external_variation_id,variation_id,source_outbox_version,source_version,desired_quantity,payload,
  idempotency_key,status,priority)
select distinct on(j.organization_id,j.account_id,j.external_listing_id,j.external_variation_id,j.variation_id)
  j.organization_id,'stock_write',j.channel,j.account_id,j.external_listing_id,j.external_variation_id,
  j.variation_id,coalesce(latest.version,j.source_version),coalesce(latest.version,j.source_version),
  sync_private.job_stock_quantity(j),j.payload,
  concat('erp-authority:20261209141208:',j.organization_id,':',j.account_id,':',j.external_listing_id,':',
    j.external_variation_id,':',j.variation_id),'pending',1000
from public.sync_conflicts c
join public.sync_jobs j on j.id=c.job_id
join ml_private.stock_products product on(product.org,product.channel,product.account,
  product.external_listing_id,product.external_variation_id)=(j.organization_id,j.channel,j.account_id,
  j.external_listing_id,j.external_variation_id)
join ml_private.locations location on(location.org,location.account,location.store,location.node)=
  (product.org,product.account,product.store,product.node)
left join lateral(select o.version from public.inventory_outbox o where o.organization_id=j.organization_id
  and(o.payload->>'variation_id')::uuid=j.variation_id order by o.version desc limit 1)latest on true
where c.status='open' and c.channel='ML'
order by j.organization_id,j.account_id,j.external_listing_id,j.external_variation_id,j.variation_id,c.created_at desc
on conflict(idempotency_key)where idempotency_key is not null do nothing;

update public.sync_jobs j set status='superseded',last_error_code=null,
  last_error_message='Substituída pela política de estoque central do ERP.',updated_at=clock_timestamp()
where j.status='conflict' and j.channel='ML' and exists(
  select from public.sync_conflicts c where c.job_id=j.id and c.status='open'
);

update public.sync_conflicts c set status='resolved',resolution='central',resolved_at=clock_timestamp()
where c.status='open' and c.channel='ML' and exists(
  select from public.sync_jobs j
  join ml_private.stock_products product on(product.org,product.channel,product.account,
    product.external_listing_id,product.external_variation_id)=(j.organization_id,j.channel,j.account_id,
    j.external_listing_id,j.external_variation_id)
  join ml_private.locations location on(location.org,location.account,location.store,location.node)=
    (product.org,product.account,product.store,product.node)
  where j.id=c.job_id
);
