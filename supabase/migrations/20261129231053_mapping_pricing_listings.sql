create schema if not exists mapping_private;
create schema if not exists pricing_private;
revoke all on schema mapping_private,pricing_private from public,anon,authenticated;

alter table public.marketplace_accounts
  add column capabilities jsonb not null default '[]'::jsonb
    check(jsonb_typeof(capabilities)='array');
alter table public.listing_variations
  add column external_sku text,
  add column barcode text,
  add column attributes jsonb not null default '{}'::jsonb check(jsonb_typeof(attributes)='object');

create function mapping_private.normalized(value text) returns text
language sql immutable parallel safe set search_path='' as $$
  select nullif(lower(regexp_replace(btrim(value),'[^[:alnum:]]','','g')),'')
$$;

create table public.listing_mapping_suggestions(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  channel text not null,
  account_id uuid not null,
  external_listing_id text not null,
  external_variation_id text not null,
  suggested_variation_id uuid,
  match_kind text not null check(match_kind in('ean','sku','similarity','conflict')),
  confidence_bps integer not null check(confidence_bps between 0 and 10000),
  reason text not null check(btrim(reason)<>''),
  status text not null check(status in('suggested','auto_mapped','resolved','rejected','conflict')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id),
  foreign key(organization_id,channel,account_id,external_listing_id,external_variation_id)
    references public.listing_variations on delete cascade,
  foreign key(organization_id,suggested_variation_id)
    references public.variations(organization_id,id),
  unique(organization_id,channel,account_id,external_listing_id,external_variation_id,
    suggested_variation_id,match_kind)
);
create index mapping_suggestions_org_status_idx
  on public.listing_mapping_suggestions(organization_id,status,created_at desc);

create table public.mapping_conflicts(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  channel text not null,
  account_id uuid not null,
  external_listing_id text not null,
  external_variation_id text not null,
  conflict_kind text not null check(conflict_kind in('duplicate_ean','duplicate_sku','mapping_changed')),
  candidate_variation_ids uuid[] not null check(cardinality(candidate_variation_ids)>1),
  status text not null default 'open' check(status in('open','resolved','rejected')),
  resolution text,
  resolved_by uuid references auth.users(id),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key(organization_id,channel,account_id,external_listing_id,external_variation_id)
    references public.listing_variations on delete cascade,
  unique(organization_id,channel,account_id,external_listing_id,external_variation_id,conflict_kind,status)
);
create index mapping_conflicts_org_status_idx on public.mapping_conflicts(organization_id,status,created_at desc);

create table public.listing_mapping_history(
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  channel text not null,
  account_id uuid not null,
  external_listing_id text not null,
  external_variation_id text not null,
  previous_variation_id uuid,
  variation_id uuid,
  action text not null check(action in('auto_mapped','mapped','unmapped','rejected','conflict_resolved')),
  reason text not null,
  actor_id uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create index listing_mapping_history_org_created_idx
  on public.listing_mapping_history(organization_id,created_at desc,id desc);

create table public.price_settings(
  organization_id uuid not null references public.organizations(id) on delete cascade,
  variation_id uuid not null,
  channel text not null check(channel in('central','ML','Shopee')),
  account_id uuid not null default '00000000-0000-0000-0000-000000000000',
  currency text not null default 'BRL' check(currency ~ '^[A-Z]{3}$'),
  price_minor bigint not null check(price_minor>=0),
  minimum_price_minor bigint not null default 0 check(minimum_price_minor>=0),
  cost_minor bigint not null default 0 check(cost_minor>=0),
  markup_bps integer not null default 0 check(markup_bps>=0),
  target_margin_bps integer not null default 0 check(target_margin_bps between 0 and 9999),
  discount_bps integer not null default 0 check(discount_bps between 0 and 10000),
  marketplace_fee_bps integer not null default 0 check(marketplace_fee_bps between 0 and 10000),
  payment_fee_bps integer not null default 0 check(payment_fee_bps between 0 and 10000),
  freight_minor bigint not null default 0 check(freight_minor>=0),
  tax_minor bigint not null default 0 check(tax_minor>=0),
  promotion jsonb not null default '{}'::jsonb check(jsonb_typeof(promotion)='object'),
  updated_at timestamptz not null default now(),
  updated_by uuid not null references auth.users(id),
  primary key(organization_id,variation_id,channel,account_id),
  foreign key(organization_id,variation_id) references public.variations(organization_id,id),
  check((channel='central' and account_id='00000000-0000-0000-0000-000000000000') or channel<>'central')
);
create index price_settings_org_channel_idx on public.price_settings(organization_id,channel,variation_id);

create table public.price_history(
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  variation_id uuid not null,
  channel text not null,
  account_id uuid not null,
  currency text not null,
  price_minor bigint not null,
  minimum_price_minor bigint not null,
  cost_minor bigint not null,
  discount_bps integer not null,
  marketplace_fee_bps integer not null,
  payment_fee_bps integer not null,
  freight_minor bigint not null,
  tax_minor bigint not null,
  profit_minor bigint not null,
  changed_by uuid not null references auth.users(id),
  preview_hash text not null,
  created_at timestamptz not null default now(),
  foreign key(organization_id,variation_id) references public.variations(organization_id,id)
);
create index price_history_org_created_idx on public.price_history(organization_id,created_at desc,id desc);

create table public.price_change_previews(
  token uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  actor_id uuid not null references auth.users(id),
  payload jsonb not null check(jsonb_typeof(payload)='array'),
  preview_hash text not null,
  expires_at timestamptz not null,
  applied_at timestamptz,
  created_at timestamptz not null default clock_timestamp()
);
create index price_change_previews_expiry_idx on public.price_change_previews(expires_at) where applied_at is null;

create table public.listing_command_previews(
  token uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  actor_id uuid not null references auth.users(id),
  payload jsonb not null check(jsonb_typeof(payload)='array'),
  preview_hash text not null,
  expires_at timestamptz not null,
  applied_at timestamptz,
  created_at timestamptz not null default clock_timestamp()
);
create index listing_command_previews_expiry_idx on public.listing_command_previews(expires_at) where applied_at is null;

do $$
declare rel text;
begin
  foreach rel in array array['listing_mapping_suggestions','mapping_conflicts','listing_mapping_history',
    'price_settings','price_history','price_change_previews','listing_command_previews'] loop
    execute format('alter table public.%I enable row level security',rel);
    execute format('revoke all on public.%I from public,anon,authenticated,service_role',rel);
    execute format('grant select,insert,update,delete on public.%I to service_role',rel);
  end loop;
  foreach rel in array array['listing_mapping_suggestions','mapping_conflicts','listing_mapping_history',
    'price_settings','price_history'] loop
    execute format('grant select on public.%I to authenticated',rel);
    execute format('create policy tenant_read on public.%I for select to authenticated using
      (organization_id in(select organization_id from public.organization_members where user_id=(select auth.uid())))',rel);
  end loop;
end $$;

revoke insert,delete on public.listing_mappings from authenticated;

create function public.suggest_listing_mappings(org_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare item record; candidates uuid[]; candidate uuid; suggestion_count integer:=0; auto_count integer:=0;
begin
  if not public.has_permission('mappings','write',org_id) then
    raise exception 'Sem permissão para sugerir vínculos' using errcode='42501';
  end if;
  for item in
    select lv.*,l.title from public.listing_variations lv join public.listings l using
      (organization_id,channel,account_id,external_listing_id)
    where lv.organization_id=org_id and not exists(select from public.listing_mappings m where
      (m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id)=
      (lv.organization_id,lv.channel,lv.account_id,lv.external_listing_id,lv.external_variation_id))
    order by lv.channel,lv.account_id,lv.external_listing_id,lv.external_variation_id
  loop
    candidates:=array[]::uuid[];
    if mapping_private.normalized(item.barcode) is not null then
      select coalesce(array_agg(v.id order by v.id),array[]::uuid[]) into candidates
      from public.variations v where v.organization_id=org_id
        and mapping_private.normalized(v.ean)=mapping_private.normalized(item.barcode);
    end if;
    if cardinality(candidates)>1 then
      insert into public.mapping_conflicts(organization_id,channel,account_id,external_listing_id,
        external_variation_id,conflict_kind,candidate_variation_ids)
      values(org_id,item.channel,item.account_id,item.external_listing_id,item.external_variation_id,
        'duplicate_ean',candidates) on conflict do nothing;
      insert into public.listing_mapping_suggestions(organization_id,channel,account_id,external_listing_id,
        external_variation_id,match_kind,confidence_bps,reason,status)
      values(org_id,item.channel,item.account_id,item.external_listing_id,item.external_variation_id,
        'conflict',10000,'EAN normalizado corresponde a mais de um SKU','conflict') on conflict do nothing;
      suggestion_count:=suggestion_count+1;
      continue;
    elsif cardinality(candidates)=1 then
      candidate:=candidates[1];
      insert into public.listing_mapping_suggestions(organization_id,channel,account_id,external_listing_id,
        external_variation_id,suggested_variation_id,match_kind,confidence_bps,reason,status)
      values(org_id,item.channel,item.account_id,item.external_listing_id,item.external_variation_id,candidate,
        'ean',10000,'EAN normalizado exato e único','auto_mapped') on conflict do nothing;
      insert into public.listing_mappings values(org_id,item.channel,item.account_id,item.external_listing_id,
        item.external_variation_id,candidate) on conflict do nothing;
      if found then
        insert into public.listing_mapping_history(organization_id,channel,account_id,external_listing_id,
          external_variation_id,variation_id,action,reason,actor_id)
        values(org_id,item.channel,item.account_id,item.external_listing_id,item.external_variation_id,candidate,
          'auto_mapped','EAN normalizado exato e único',auth.uid());
        auto_count:=auto_count+1;
      end if;
      suggestion_count:=suggestion_count+1;
      continue;
    end if;

    candidates:=array[]::uuid[];
    if mapping_private.normalized(item.external_sku) is not null then
      select coalesce(array_agg(v.id order by v.id),array[]::uuid[]) into candidates
      from public.variations v where v.organization_id=org_id
        and mapping_private.normalized(v.sku)=mapping_private.normalized(item.external_sku);
    end if;
    if cardinality(candidates)>1 then
      insert into public.mapping_conflicts(organization_id,channel,account_id,external_listing_id,
        external_variation_id,conflict_kind,candidate_variation_ids)
      values(org_id,item.channel,item.account_id,item.external_listing_id,item.external_variation_id,
        'duplicate_sku',candidates) on conflict do nothing;
      insert into public.listing_mapping_suggestions(organization_id,channel,account_id,external_listing_id,
        external_variation_id,match_kind,confidence_bps,reason,status)
      values(org_id,item.channel,item.account_id,item.external_listing_id,item.external_variation_id,
        'conflict',10000,'SKU normalizado corresponde a mais de um item','conflict') on conflict do nothing;
      suggestion_count:=suggestion_count+1;
      continue;
    elsif cardinality(candidates)=1 then
      candidate:=candidates[1];
      insert into public.listing_mapping_suggestions(organization_id,channel,account_id,external_listing_id,
        external_variation_id,suggested_variation_id,match_kind,confidence_bps,reason,status)
      values(org_id,item.channel,item.account_id,item.external_listing_id,item.external_variation_id,candidate,
        'sku',10000,'SKU normalizado exato e único','auto_mapped') on conflict do nothing;
      insert into public.listing_mappings values(org_id,item.channel,item.account_id,item.external_listing_id,
        item.external_variation_id,candidate) on conflict do nothing;
      if found then
        insert into public.listing_mapping_history(organization_id,channel,account_id,external_listing_id,
          external_variation_id,variation_id,action,reason,actor_id)
        values(org_id,item.channel,item.account_id,item.external_listing_id,item.external_variation_id,candidate,
          'auto_mapped','SKU normalizado exato e único',auth.uid());
        auto_count:=auto_count+1;
      end if;
      suggestion_count:=suggestion_count+1;
      continue;
    end if;

    select v.id into candidate from public.variations v join public.products p
      on(p.organization_id,p.id)=(v.organization_id,v.product_id)
      where v.organization_id=org_id and mapping_private.normalized(item.title) like
        '%'||mapping_private.normalized(p.name)||'%' order by v.sku,v.id limit 1;
    if candidate is not null then
      insert into public.listing_mapping_suggestions(organization_id,channel,account_id,external_listing_id,
        external_variation_id,suggested_variation_id,match_kind,confidence_bps,reason,status)
      values(org_id,item.channel,item.account_id,item.external_listing_id,item.external_variation_id,candidate,
        'similarity',7000,'Título ou atributos semelhantes; revisão obrigatória','suggested') on conflict do nothing;
      suggestion_count:=suggestion_count+1;
    end if;
  end loop;
  return jsonb_build_object('suggestions',suggestion_count,'auto_mapped',auto_count);
end $$;

create function public.resolve_listing_mappings(org_id uuid,resolutions jsonb,decision text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare suggestion public.listing_mapping_suggestions; resolution jsonb; suggestion_id uuid; chosen_variation_id uuid;
  target_variation uuid; affected integer:=0; needed text;
begin
  if jsonb_typeof(resolutions)<>'array' or jsonb_array_length(resolutions)=0 or decision not in('map','reject') then
    raise exception 'Resolução inválida' using errcode='22023';
  end if;
  needed:=case when jsonb_array_length(resolutions)>1 then 'bulk_write' else 'write' end;
  if not public.has_permission('mappings',needed,org_id) then raise exception 'Sem permissão' using errcode='42501'; end if;
  for resolution in select value from jsonb_array_elements(resolutions) loop
    if jsonb_typeof(resolution)<>'object' or resolution-array['suggestion_id','chosen_variation_id']<>'{}'
      or jsonb_typeof(resolution->'suggestion_id')<>'string'
      or coalesce(jsonb_typeof(resolution->'chosen_variation_id'),'null') not in('string','null') then
      raise exception 'Resolução inválida' using errcode='22023';
    end if;
    suggestion_id:=(resolution->>'suggestion_id')::uuid;
    chosen_variation_id:=nullif(resolution->>'chosen_variation_id','')::uuid;
    select * into suggestion from public.listing_mapping_suggestions s
      where s.id=suggestion_id and s.organization_id=org_id and s.status in('suggested','conflict') for update;
    if not found then continue; end if;
    if decision='map' then
      target_variation:=case when suggestion.status='conflict' then chosen_variation_id else suggestion.suggested_variation_id end;
      if target_variation is null then raise exception 'Conflito exige escolha de SKU' using errcode='22023'; end if;
      if suggestion.status='conflict' and not exists(select from public.mapping_conflicts c
        where (c.organization_id,c.channel,c.account_id,c.external_listing_id,c.external_variation_id)=
          (org_id,suggestion.channel,suggestion.account_id,suggestion.external_listing_id,suggestion.external_variation_id)
          and c.status='open' and target_variation=any(c.candidate_variation_ids) for update) then
        raise exception 'SKU não pertence ao conflito' using errcode='22023';
      end if;
      insert into public.listing_mappings values(suggestion.organization_id,suggestion.channel,suggestion.account_id,
        suggestion.external_listing_id,suggestion.external_variation_id,target_variation)
      on conflict(organization_id,channel,account_id,external_listing_id,external_variation_id)
      do update set variation_id=excluded.variation_id;
      insert into public.listing_mapping_history(organization_id,channel,account_id,external_listing_id,
        external_variation_id,variation_id,action,reason,actor_id)
      values(org_id,suggestion.channel,suggestion.account_id,suggestion.external_listing_id,
        suggestion.external_variation_id,target_variation,
        case when suggestion.status='conflict' then 'conflict_resolved' else 'mapped' end,suggestion.reason,auth.uid());
      update public.mapping_conflicts set status='resolved',resolution=target_variation::text,resolved_by=auth.uid()
        where (organization_id,channel,account_id,external_listing_id,external_variation_id)=
          (org_id,suggestion.channel,suggestion.account_id,suggestion.external_listing_id,suggestion.external_variation_id)
          and status='open';
    else
      insert into public.listing_mapping_history(organization_id,channel,account_id,external_listing_id,
        external_variation_id,variation_id,action,reason,actor_id)
      values(org_id,suggestion.channel,suggestion.account_id,suggestion.external_listing_id,
        suggestion.external_variation_id,suggestion.suggested_variation_id,'rejected',suggestion.reason,auth.uid());
    end if;
    update public.listing_mapping_suggestions set status=case when decision='map' then 'resolved' else 'rejected' end,
      resolved_by=auth.uid(),resolved_at=clock_timestamp() where id=suggestion.id;
    affected:=affected+1;
  end loop;
  return jsonb_build_object('affected',affected);
end $$;

create function public.resolve_listing_mappings(org_id uuid,suggestion_ids uuid[],decision text,chosen_variation_id uuid)
returns jsonb language sql security definer set search_path='' as $$
  select public.resolve_listing_mappings(org_id,coalesce((select jsonb_agg(jsonb_build_object(
    'suggestion_id',suggestion_id,'chosen_variation_id',chosen_variation_id)) from unnest(suggestion_ids) suggestion_id),'[]'::jsonb),decision)
$$;

create function public.resolve_listing_mappings(org_id uuid,suggestion_ids uuid[],decision text)
returns jsonb language sql security definer set search_path='' as $$
  select public.resolve_listing_mappings(org_id,suggestion_ids,decision,null)
$$;

create function public.set_listing_mapping(org_id uuid,provider text,marketplace_account_id uuid,
  listing_id text,external_variation text,internal_variation uuid,reason text) returns void
language plpgsql security definer set search_path='' as $$
declare previous uuid;
begin
  if not public.has_permission('mappings','write',org_id) then raise exception 'Sem permissão' using errcode='42501'; end if;
  if nullif(btrim(reason),'') is null or not exists(select from public.listing_variations v where
    (v.organization_id,v.channel,v.account_id,v.external_listing_id,v.external_variation_id)=
    (org_id,provider,marketplace_account_id,listing_id,external_variation))
    or (internal_variation is not null and not exists(select from public.variations v where
      (v.organization_id,v.id)=(org_id,internal_variation))) then
    raise exception 'Vínculo inválido' using errcode='22023';
  end if;
  select variation_id into previous from public.listing_mappings where
    (organization_id,channel,account_id,external_listing_id,external_variation_id)=
    (org_id,provider,marketplace_account_id,listing_id,external_variation) for update;
  if internal_variation is null then
    delete from public.listing_mappings where
      (organization_id,channel,account_id,external_listing_id,external_variation_id)=
      (org_id,provider,marketplace_account_id,listing_id,external_variation);
  else
    insert into public.listing_mappings values(org_id,provider,marketplace_account_id,listing_id,external_variation,internal_variation)
    on conflict(organization_id,channel,account_id,external_listing_id,external_variation_id)
    do update set variation_id=excluded.variation_id;
  end if;
  insert into public.listing_mapping_history(organization_id,channel,account_id,external_listing_id,
    external_variation_id,previous_variation_id,variation_id,action,reason,actor_id)
  values(org_id,provider,marketplace_account_id,listing_id,external_variation,previous,internal_variation,
    case when internal_variation is null then 'unmapped' else 'mapped' end,btrim(reason),auth.uid());
end $$;

create function pricing_private.enrich_change(org uuid,item jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare variation uuid; price bigint; minimum bigint; cost bigint; discount integer; market_fee integer;
  payment_fee integer; freight bigint; tax bigint; markup integer; margin integer; channel text; account uuid;
  profit bigint; exact_profit numeric;
begin
  if jsonb_typeof(item)<>'object' then raise exception 'Alteração de preço inválida' using errcode='22023'; end if;
  variation:=(item->>'variation_id')::uuid;
  if not exists(select from public.variations v where (v.organization_id,v.id)=(org,variation)) then
    raise exception 'SKU inválido' using errcode='23503';
  end if;
  price:=(item->>'price_minor')::bigint;
  minimum:=coalesce((item->>'minimum_price_minor')::bigint,0);
  cost:=coalesce((item->>'cost_minor')::bigint,
    (select v.cost_minor from public.variations v where (v.organization_id,v.id)=(org,variation)));
  discount:=coalesce((item->>'discount_bps')::integer,0);
  market_fee:=coalesce((item->>'marketplace_fee_bps')::integer,0);
  payment_fee:=coalesce((item->>'payment_fee_bps')::integer,0);
  freight:=coalesce((item->>'freight_minor')::bigint,0); tax:=coalesce((item->>'tax_minor')::bigint,0);
  markup:=coalesce((item->>'markup_bps')::integer,0); margin:=coalesce((item->>'target_margin_bps')::integer,0);
  channel:=coalesce(item->>'channel','central');
  account:=coalesce((item->>'account_id')::uuid,'00000000-0000-0000-0000-000000000000');
  if price<minimum or minimum<0 or cost<0 or freight<0 or tax<0 or markup<0
    or discount not between 0 and 10000 or market_fee not between 0 and 10000
    or payment_fee not between 0 and 10000 or margin not between 0 and 9999
    or discount+market_fee+payment_fee>=10000 or channel not in('central','ML','Shopee') then
    raise exception 'Preço abaixo do mínimo ou parâmetros inválidos' using errcode='23514';
  end if;
  exact_profit:=price::numeric-(price::numeric*(discount+market_fee+payment_fee)/10000)-freight-tax-cost;
  profit:=round(exact_profit);
  return item||jsonb_build_object('variation_id',variation,'channel',channel,'account_id',account,
    'currency',coalesce(item->>'currency','BRL'),'price_minor',price,'minimum_price_minor',minimum,
    'cost_minor',cost,'markup_bps',markup,'target_margin_bps',margin,'discount_bps',discount,
    'marketplace_fee_bps',market_fee,'payment_fee_bps',payment_fee,'freight_minor',freight,
    'tax_minor',tax,'promotion',coalesce(item->'promotion','{}'::jsonb),'profit_minor',profit);
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception 'Alteração de preço inválida' using errcode='22023';
end $$;

create function public.preview_price_change(org_id uuid,changes jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare affected integer; item jsonb; enriched jsonb:='[]'::jsonb; token uuid:=gen_random_uuid();
  expiry timestamptz:=clock_timestamp()+interval '15 minutes'; hash text; needed text;
begin
  if jsonb_typeof(changes)<>'array' then raise exception 'Lote inválido' using errcode='22023'; end if;
  affected:=jsonb_array_length(changes);
  if affected<1 or affected>500 then raise exception 'Lote deve conter de 1 a 500 preços' using errcode='22023'; end if;
  needed:=case when affected>1 then 'bulk_write' else 'write' end;
  if not public.has_permission('pricing',needed,org_id) then raise exception 'Sem permissão' using errcode='42501'; end if;
  for item in select value from jsonb_array_elements(changes) loop
    enriched:=enriched||jsonb_build_array(pricing_private.enrich_change(org_id,item));
  end loop;
  if (select count(*) from jsonb_array_elements(enriched))<>(select count(distinct concat(value->>'variation_id','|',value->>'channel','|',value->>'account_id')) from jsonb_array_elements(enriched)) then
    raise exception 'SKU repetido no lote' using errcode='22023';
  end if;
  hash:=md5(token::text||org_id::text||enriched::text||expiry::text);
  insert into public.price_change_previews(token,organization_id,actor_id,payload,preview_hash,expires_at)
    values(token,org_id,auth.uid(),enriched,hash,expiry);
  return jsonb_build_object('token',token,'hash',hash,'expires_at',expiry,'affected',affected,'items',enriched);
end $$;

create function public.apply_price_change(org_id uuid,preview_token uuid,preview_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare preview public.price_change_previews; item jsonb; affected integer; needed text;
begin
  select * into preview from public.price_change_previews p where p.token=preview_token and p.organization_id=org_id for update;
  if preview.token is null or preview.actor_id is distinct from auth.uid() or preview.preview_hash is distinct from preview_hash
    or preview.applied_at is not null or preview.expires_at<=clock_timestamp() then
    raise exception 'Prévia inválida, expirada ou já aplicada' using errcode='22023';
  end if;
  affected:=jsonb_array_length(preview.payload); needed:=case when affected>1 then 'bulk_write' else 'write' end;
  if not public.has_permission('pricing',needed,org_id) then raise exception 'Sem permissão' using errcode='42501'; end if;
  for item in select value from jsonb_array_elements(preview.payload) loop
    insert into public.price_settings(organization_id,variation_id,channel,account_id,currency,price_minor,
      minimum_price_minor,cost_minor,markup_bps,target_margin_bps,discount_bps,marketplace_fee_bps,
      payment_fee_bps,freight_minor,tax_minor,promotion,updated_by)
    values(org_id,(item->>'variation_id')::uuid,item->>'channel',(item->>'account_id')::uuid,item->>'currency',
      (item->>'price_minor')::bigint,(item->>'minimum_price_minor')::bigint,(item->>'cost_minor')::bigint,
      (item->>'markup_bps')::integer,(item->>'target_margin_bps')::integer,(item->>'discount_bps')::integer,
      (item->>'marketplace_fee_bps')::integer,(item->>'payment_fee_bps')::integer,
      (item->>'freight_minor')::bigint,(item->>'tax_minor')::bigint,item->'promotion',auth.uid())
    on conflict(organization_id,variation_id,channel,account_id) do update set currency=excluded.currency,
      price_minor=excluded.price_minor,minimum_price_minor=excluded.minimum_price_minor,cost_minor=excluded.cost_minor,
      markup_bps=excluded.markup_bps,target_margin_bps=excluded.target_margin_bps,discount_bps=excluded.discount_bps,
      marketplace_fee_bps=excluded.marketplace_fee_bps,payment_fee_bps=excluded.payment_fee_bps,
      freight_minor=excluded.freight_minor,tax_minor=excluded.tax_minor,promotion=excluded.promotion,
      updated_at=clock_timestamp(),updated_by=excluded.updated_by;
    insert into public.price_history(organization_id,variation_id,channel,account_id,currency,price_minor,
      minimum_price_minor,cost_minor,discount_bps,marketplace_fee_bps,payment_fee_bps,freight_minor,tax_minor,
      profit_minor,changed_by,preview_hash)
    values(org_id,(item->>'variation_id')::uuid,item->>'channel',(item->>'account_id')::uuid,item->>'currency',
      (item->>'price_minor')::bigint,(item->>'minimum_price_minor')::bigint,(item->>'cost_minor')::bigint,
      (item->>'discount_bps')::integer,(item->>'marketplace_fee_bps')::integer,
      (item->>'payment_fee_bps')::integer,(item->>'freight_minor')::bigint,(item->>'tax_minor')::bigint,
      (item->>'profit_minor')::bigint,auth.uid(),preview.preview_hash);
  end loop;
  update public.price_change_previews set applied_at=clock_timestamp() where token=preview_token;
  return jsonb_build_object('affected',affected,'applied_at',clock_timestamp());
end $$;

alter table public.listing_commands drop constraint listing_commands_status_check;
alter table public.listing_commands drop constraint listing_commands_kind_check;
update public.listing_commands set status=case status when 'running' then 'processing' when 'done' then 'confirmed'
  when 'failed' then 'dead_letter' else status end;
alter table public.listing_commands add check(status in
  ('draft','previewed','queued','processing','confirmed','retryable','dead_letter','conflict'));
alter table public.listing_commands add check(kind in('price','status','edit'));
drop index public.listing_commands_queue_idx;
create index listing_commands_queue_idx on public.listing_commands(status,available_at,created_at)
  where status in('queued','processing','retryable');

create table public.listing_command_history(
  id bigint generated always as identity primary key,
  command_id uuid not null references public.listing_commands(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  status text not null,
  actor_id uuid references auth.users(id),
  created_at timestamptz not null default clock_timestamp()
);
create index listing_command_history_org_created_idx on public.listing_command_history(organization_id,created_at desc,id desc);
alter table public.listing_command_history enable row level security;
revoke all on public.listing_command_history from public,anon,authenticated,service_role;
grant select on public.listing_command_history to authenticated;
grant select,insert,update,delete on public.listing_command_history to service_role;
create policy tenant_read on public.listing_command_history for select to authenticated using
  (organization_id in(select organization_id from public.organization_members where user_id=(select auth.uid())));

create function pricing_private.audit_listing_command() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and new.status is distinct from old.status and not (
    (old.status='draft' and new.status='previewed') or
    (old.status='previewed' and new.status='queued') or
    (old.status='queued' and new.status='processing') or
    (old.status='processing' and new.status in('processing','confirmed','retryable','dead_letter','conflict')) or
    (old.status='retryable' and new.status='queued') or
    (old.status='conflict' and new.status in('queued','dead_letter'))
  ) then raise exception 'Transição inválida de comando: % -> %',old.status,new.status using errcode='23514'; end if;
  if tg_op='INSERT' or new.status is distinct from old.status then
    insert into public.listing_command_history(command_id,organization_id,status,actor_id)
      values(new.id,new.organization_id,new.status,auth.uid());
  end if;
  return new;
end $$;
create trigger audit_listing_command after insert or update of status on public.listing_commands
for each row execute function pricing_private.audit_listing_command();

create or replace function public.queue_listing_drafts() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.status='connected' and new.listing_write_enabled then
    update public.listing_commands set status='previewed'
      where organization_id=new.organization_id and channel=new.channel and account_id=new.id and status='draft';
    update public.listing_commands set status='queued',available_at=clock_timestamp()
      where organization_id=new.organization_id and channel=new.channel and account_id=new.id and status='previewed';
  end if;
  return new;
end $$;

create or replace function public.claim_listing_command(worker uuid,provider text)
returns setof public.listing_commands language sql security definer set search_path='' as $$
  with candidate as (
    select c.id from public.listing_commands c join public.marketplace_accounts a
      on(a.organization_id,a.channel,a.id)=(c.organization_id,c.channel,c.account_id)
    where ((c.status='queued' and c.available_at<=clock_timestamp())
      or (c.status='processing' and c.lease_expires_at<clock_timestamp())) and c.channel=provider
      and a.status='connected' and a.listing_write_enabled
      and a.capabilities ? case when c.kind='price' then 'price.write' else 'listing.edit' end
      and (c.kind<>'edit' or not(c.payload ? 'price_minor') or a.capabilities ? 'price.write')
    order by c.available_at,c.created_at,c.id for update of c skip locked limit 1
  )
  update public.listing_commands c set status='processing',worker_id=worker,attempt=c.attempt+1,
    lease_expires_at=clock_timestamp()+interval '10 minutes'
    from candidate where c.id=candidate.id returning c.*
$$;

create function pricing_private.required_listing_capabilities(item jsonb) returns text[]
language plpgsql immutable set search_path='' as $$
declare kind text:=item->>'kind'; payload jsonb:=item->'payload'; price numeric;
begin
  if jsonb_typeof(item)<>'object' or item-array['channel','account_id','external_listing_id','external_variation_id','kind','payload','idempotency_key']<>'{}'
    or kind not in('price','status','edit') or jsonb_typeof(payload)<>'object' then
    raise exception 'Comando inválido' using errcode='22023';
  end if;
  if kind='price' then
    if payload-array['price_minor']<>'{}' or jsonb_typeof(payload->'price_minor')<>'number' then
      raise exception 'Preço inválido' using errcode='22023'; end if;
    price:=(payload->>'price_minor')::numeric;
    if price<0 or price<>trunc(price) then raise exception 'Preço inválido' using errcode='22023'; end if;
    return array['price.write'];
  elsif kind='status' then
    if payload-array['status']<>'{}' or jsonb_typeof(payload->'status')<>'string'
      or payload->>'status' not in('active','paused') then raise exception 'Status inválido' using errcode='22023'; end if;
    return array['listing.edit'];
  end if;
  if payload-array['title','description','images','attributes','variations','price_minor','status']<>'{}'
    or jsonb_typeof(payload->'title')<>'string' or nullif(btrim(payload->>'title'),'') is null
    or jsonb_typeof(payload->'description')<>'string' or jsonb_typeof(payload->'images')<>'array'
    or jsonb_typeof(payload->'attributes')<>'object' or jsonb_typeof(payload->'variations')<>'array'
    or (payload ? 'price_minor' and jsonb_typeof(payload->'price_minor')<>'number') or jsonb_typeof(payload->'status')<>'string'
    or payload->>'status' not in('active','paused') then raise exception 'Edição inválida' using errcode='22023'; end if;
  if payload ? 'price_minor' then
    price:=(payload->>'price_minor')::numeric;
    if price<0 or price<>trunc(price) then raise exception 'Edição inválida' using errcode='22023'; end if;
    return array['listing.edit','price.write'];
  end if;
  return array['listing.edit'];
end $$;

create function public.preview_listing_bulk_command(org_id uuid,commands jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare affected integer; item jsonb; needed text; required_capabilities text[]; token uuid:=gen_random_uuid();
  expiry timestamptz:=clock_timestamp()+interval '15 minutes'; hash text;
begin
  if jsonb_typeof(commands)<>'array' then raise exception 'Lote inválido' using errcode='22023'; end if;
  affected:=jsonb_array_length(commands);
  if affected<1 or affected>500 then raise exception 'Lote deve conter de 1 a 500 anúncios' using errcode='22023'; end if;
  needed:=case when affected>1 then 'bulk_write' else 'write' end;
  if not public.has_permission('listings',needed,org_id) then raise exception 'Sem permissão' using errcode='42501'; end if;
  for item in select value from jsonb_array_elements(commands) loop
    required_capabilities:=pricing_private.required_listing_capabilities(item);
    if not exists(select from public.listing_variations v join public.marketplace_accounts a
      on(a.organization_id,a.channel,a.id)=(v.organization_id,v.channel,v.account_id)
      where (v.organization_id,v.channel,v.account_id,v.external_listing_id,v.external_variation_id)=
      (org_id,item->>'channel',(item->>'account_id')::uuid,item->>'external_listing_id',item->>'external_variation_id')
      and a.capabilities ?& required_capabilities and a.listing_write_enabled) then
      raise exception 'Anúncio inexistente ou capacidade indisponível' using errcode='42501';
    end if;
  end loop;
  hash:=md5(token::text||org_id::text||commands::text||expiry::text);
  insert into public.listing_command_previews(token,organization_id,actor_id,payload,preview_hash,expires_at)
    values(token,org_id,auth.uid(),commands,hash,expiry);
  return jsonb_build_object('token',token,'hash',hash,'expires_at',expiry,'affected',affected);
exception when invalid_text_representation then raise exception 'Comando inválido' using errcode='22023';
end $$;

create function public.apply_listing_bulk_command(org_id uuid,preview_token uuid,preview_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare preview public.listing_command_previews; item jsonb; command_id uuid; affected integer; needed text;
  index integer:=0; required_capabilities text[]; account public.marketplace_accounts;
begin
  select * into preview from public.listing_command_previews p where p.token=preview_token and p.organization_id=org_id for update;
  if preview.token is null or preview.actor_id is distinct from auth.uid() or preview.preview_hash is distinct from preview_hash
    or preview.applied_at is not null or preview.expires_at<=clock_timestamp() then
    raise exception 'Prévia inválida, expirada ou já aplicada' using errcode='22023';
  end if;
  affected:=jsonb_array_length(preview.payload); needed:=case when affected>1 then 'bulk_write' else 'write' end;
  if not public.has_permission('listings',needed,org_id) then raise exception 'Sem permissão' using errcode='42501'; end if;
  for item in select value from jsonb_array_elements(preview.payload) loop
    required_capabilities:=pricing_private.required_listing_capabilities(item);
    select a.* into account from public.marketplace_accounts a where
      (a.organization_id,a.channel,a.id)=(org_id,item->>'channel',(item->>'account_id')::uuid) for update;
    if account.id is null or not account.listing_write_enabled or not(account.capabilities ?& required_capabilities)
      or not exists(select from public.listing_variations v where
        (v.organization_id,v.channel,v.account_id,v.external_listing_id,v.external_variation_id)=
        (org_id,item->>'channel',(item->>'account_id')::uuid,item->>'external_listing_id',item->>'external_variation_id')) then
      raise exception 'Capacidade de anúncio revogada' using errcode='42501';
    end if;
    index:=index+1;
    insert into public.listing_commands(organization_id,channel,account_id,external_listing_id,
      external_variation_id,kind,payload,idempotency_key,requested_by,status)
    values(org_id,item->>'channel',(item->>'account_id')::uuid,item->>'external_listing_id',
      item->>'external_variation_id',item->>'kind',item->'payload',
      coalesce(nullif(btrim(item->>'idempotency_key'),''),preview.token::text||':'||index),auth.uid(),'draft')
    returning id into command_id;
    update public.listing_commands set status='previewed' where id=command_id;
    if exists(select from public.marketplace_accounts a where
      (a.organization_id,a.channel,a.id)=(org_id,item->>'channel',(item->>'account_id')::uuid)
      and a.status='connected' and a.listing_write_enabled) then
      update public.listing_commands set status='queued',available_at=clock_timestamp() where id=command_id;
    end if;
  end loop;
  update public.listing_command_previews set applied_at=clock_timestamp() where token=preview_token;
  return jsonb_build_object('affected',affected,'applied_at',clock_timestamp());
end $$;

do $$
declare signature text;
begin
  foreach signature in array array[
    'public.suggest_listing_mappings(uuid)','public.resolve_listing_mappings(uuid,jsonb,text)',
    'public.resolve_listing_mappings(uuid,uuid[],text)',
    'public.resolve_listing_mappings(uuid,uuid[],text,uuid)',
    'public.set_listing_mapping(uuid,text,uuid,text,text,uuid,text)',
    'public.preview_price_change(uuid,jsonb)','public.apply_price_change(uuid,uuid,text)',
    'public.preview_listing_bulk_command(uuid,jsonb)','public.apply_listing_bulk_command(uuid,uuid,text)'
  ] loop
    execute format('revoke all on function %s from public,anon',signature);
    execute format('grant execute on function %s to authenticated',signature);
  end loop;
end $$;
