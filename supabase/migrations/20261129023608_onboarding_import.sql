create or replace function public.bootstrap_organization(org_name text)
returns uuid language plpgsql security definer set search_path='' as $$
declare org uuid;
begin
  if auth.uid() is null then raise exception using errcode='42501',message='Authentication required'; end if;
  if btrim(coalesce(org_name,''))='' then raise exception using errcode='22023',message='Invalid organization name'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(auth.uid()::text,0));
  if exists(select 1 from public.organization_members m where m.user_id=auth.uid()) then
    raise exception using errcode='42501',message='User already belongs to an organization';
  end if;
  insert into public.organizations(name) values(btrim(org_name)) returning id into org;
  insert into public.organization_members(organization_id,user_id,role) values(org,auth.uid(),'owner');
  insert into public.warehouses(organization_id,name) values(org,'Principal');
  return org;
end $$;
revoke all on function public.bootstrap_organization(text) from public,anon;
grant execute on function public.bootstrap_organization(text) to authenticated;

create or replace function public.import_catalog_rows(org_id uuid, rows jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare item jsonb; product_name text; item_sku text; product_id uuid; variation_id uuid;
  line integer:=0; results jsonb:='[]'::jsonb; product_created boolean;
begin
  if auth.uid() is null or not exists(select 1 from public.organization_members m
    where m.organization_id=org_id and m.user_id=auth.uid() and m.role in ('owner','member')) then
    raise exception using errcode='42501',message='Not authorized'; end if;
  if jsonb_typeof(rows) is distinct from 'array' or jsonb_array_length(rows)=0 or jsonb_array_length(rows)>5000 then
    raise exception using errcode='22023',message='Rows must contain between 1 and 5000 items'; end if;
  for item in select value from jsonb_array_elements(rows) loop
    line:=line+1;
    product_name:=btrim(coalesce(item->>'produto','')); item_sku:=btrim(coalesce(item->>'sku',''));
    if product_name='' or item_sku='' then raise exception using errcode='22023',message='Product and SKU are required'; end if;
    select v.id into variation_id from public.variations v where v.organization_id=org_id and v.sku=item_sku;
    if variation_id is not null then
      results:=results||jsonb_build_array(jsonb_build_object('line',line,'sku',item_sku,'status','skipped','reason','existing_sku'));
      continue;
    end if;
    product_created:=false;
    select p.id into product_id from public.products p where p.organization_id=org_id and p.name=product_name order by p.id limit 1;
    if product_id is null then insert into public.products(organization_id,name) values(org_id,product_name) returning id into product_id; product_created:=true; end if;
    insert into public.variations(organization_id,product_id,sku) values(org_id,product_id,item_sku)
      on conflict(organization_id,sku) do nothing returning id into variation_id;
    if variation_id is null and product_created then
      delete from public.products p where p.id=product_id and not exists(select 1 from public.variations v where v.product_id=p.id);
    end if;
    results:=results||jsonb_build_array(jsonb_build_object('line',line,'sku',item_sku,'status',
      case when variation_id is null then 'skipped' else 'created' end,
      'reason',case when variation_id is null then 'concurrent_sku' else null end));
  end loop;
  return results;
end $$;
revoke all on function public.import_catalog_rows(uuid,jsonb) from public,anon;
grant execute on function public.import_catalog_rows(uuid,jsonb) to authenticated;
