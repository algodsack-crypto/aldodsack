-- Controlled operational writes. The model supplies only a typed tool name
-- and parameters. This trusted contract derives permission, live source hash,
-- preview, reinforcement and idempotency before any operational mutation.
create function ai_private.action_digest(value jsonb) returns text
language sql immutable set search_path='' as $$
  select encode(sha256(convert_to(value::text,'UTF8')),'hex')
$$;

create function ai_private.exact_keys(value jsonb, allowed text[]) returns boolean
language sql immutable set search_path='' as $$
  select jsonb_typeof(value)='object' and not exists(
    select from jsonb_object_keys(value) key where not(key=any(allowed)))
$$;

create function ai_private.proposal_tool_name(model_tool text) returns text
language sql immutable set search_path='' as $$
  select case model_tool
    when 'propose_inventory_command' then 'inventory.command'
    when 'propose_catalog_save' then 'catalog.save'
    when 'propose_order_note' then 'orders.note'
    when 'propose_mapping_change' then 'mappings.change'
    when 'propose_mapping_resolution' then 'mappings.resolve'
    when 'propose_price_change' then 'pricing.change'
    when 'propose_listing_change' then 'listings.change'
    when 'propose_sync_retry' then 'sync.retry'
    when 'propose_sync_resolution' then 'sync.resolve'
    when 'propose_warehouse_create' then 'inventory.warehouse_create'
    when 'propose_bin_assignment' then 'inventory.bin_assign'
  end
$$;

create function ai_private.model_tool_name(proposal_tool text) returns text
language sql immutable set search_path='' as $$
  select case proposal_tool
    when 'inventory.command' then 'propose_inventory_command'
    when 'catalog.save' then 'propose_catalog_save'
    when 'orders.note' then 'propose_order_note'
    when 'mappings.change' then 'propose_mapping_change'
    when 'mappings.resolve' then 'propose_mapping_resolution'
    when 'pricing.change' then 'propose_price_change'
    when 'listings.change' then 'propose_listing_change'
    when 'sync.retry' then 'propose_sync_retry'
    when 'sync.resolve' then 'propose_sync_resolution'
    when 'inventory.warehouse_create' then 'propose_warehouse_create'
    when 'inventory.bin_assign' then 'propose_bin_assignment'
  end
$$;

create function ai_private.action_contract_batch(org uuid,tool_name text,input jsonb,lock_rows boolean default false)
returns jsonb language plpgsql set search_path='' as $$
declare permission text; source jsonb; preview jsonb; affected integer:=1; reinforced boolean:=false;
  items jsonb; variation uuid; warehouse uuid;
begin
  if tool_name in('propose_price_change','propose_listing_change') then
    begin
      if tool_name='propose_price_change' and input?'changes' then items:=input->'changes';
      elsif tool_name='propose_listing_change' and input?'commands' then items:=input->'commands';
      else items:=(input->>case when tool_name='propose_price_change' then 'changes_json' else 'commands_json' end)::jsonb; end if;
    exception when others then raise exception 'Lote inválido' using errcode='22023'; end;
    if jsonb_typeof(items)<>'array' or jsonb_array_length(items) not between 1 and 500 then
      raise exception 'Lote inválido' using errcode='22023'; end if;
    affected:=jsonb_array_length(items);reinforced:=affected>20;
    if tool_name='propose_price_change' then
      if not (ai_private.exact_keys(input,array['changes_json']) or ai_private.exact_keys(input,array['changes']))
        or exists(select from jsonb_array_elements(items) item
        where not exists(select from public.variations v where v.organization_id=org and v.id=(item->>'variation_id')::uuid)) then
        raise exception 'Preço indisponível' using errcode='42501'; end if;
      if lock_rows then perform from public.price_settings p where p.organization_id=org and exists(
        select from jsonb_array_elements(items) item where p.variation_id=(item->>'variation_id')::uuid
        and p.channel=coalesce(item->>'channel','central')
        and p.account_id is not distinct from nullif(item->>'account_id','')::uuid) for update; end if;
      select coalesce(jsonb_agg(to_jsonb(p)-'organization_id' order by p.variation_id,p.channel,p.account_id),'[]') into source
        from public.price_settings p where p.organization_id=org and exists(select from jsonb_array_elements(items) item
        where p.variation_id=(item->>'variation_id')::uuid and p.channel=coalesce(item->>'channel','central')
          and p.account_id is not distinct from nullif(item->>'account_id','')::uuid);
      permission:=case when affected>1 then 'pricing.bulk_write' else 'pricing.write' end;
      preview:=jsonb_build_object('title','Alterar preços','scope','Preços selecionados','affected',affected,
        'changes',(select jsonb_agg(jsonb_build_object('label',concat('Preço ',item->>'variation_id'),'before',
          (select price_minor::text from public.price_settings p where p.organization_id=org
            and p.variation_id=(item->>'variation_id')::uuid and p.channel=coalesce(item->>'channel','central')
            and p.account_id is not distinct from nullif(item->>'account_id','')::uuid limit 1),
          'after',item->>'price_minor')) from jsonb_array_elements(items) item),
        'effect','Os preços centrais serão atualizados com histórico imutável.');
    else
      if not (ai_private.exact_keys(input,array['commands_json']) or ai_private.exact_keys(input,array['commands']))
        or exists(select from jsonb_array_elements(items) item
        where not exists(select from public.listing_variations v where v.organization_id=org and v.channel=item->>'channel'
          and v.account_id=(item->>'account_id')::uuid and v.external_listing_id=item->>'external_listing_id'
          and v.external_variation_id=item->>'external_variation_id')) then raise exception 'Anúncio indisponível' using errcode='42501'; end if;
      if lock_rows then perform from public.listing_variations v where v.organization_id=org and exists(
        select from jsonb_array_elements(items) item where v.channel=item->>'channel' and v.account_id=(item->>'account_id')::uuid
        and v.external_listing_id=item->>'external_listing_id' and v.external_variation_id=item->>'external_variation_id') for update; end if;
      select coalesce(jsonb_agg(to_jsonb(v)-'organization_id' order by v.channel,v.account_id,v.external_listing_id,v.external_variation_id),'[]') into source
        from public.listing_variations v where v.organization_id=org and exists(select from jsonb_array_elements(items) item
        where v.channel=item->>'channel' and v.account_id=(item->>'account_id')::uuid
        and v.external_listing_id=item->>'external_listing_id' and v.external_variation_id=item->>'external_variation_id');
      permission:=case when affected>1 then 'listings.bulk_write' else 'listings.write' end;
      preview:=jsonb_build_object('title','Alterar anúncios','scope','Anúncios selecionados','affected',affected,
        'changes',(select jsonb_agg(jsonb_build_object('label',concat(item->>'channel',' ',item->>'external_listing_id'),
          'before','estado atual','after',item->'payload')) from jsonb_array_elements(items) item),
        'effect','Os comandos serão enfileirados no fluxo oficial dos marketplaces.',
        'external_effect','A confirmação indica fila aceita; o resultado final do marketplace continuará pendente.');
    end if;
  elsif tool_name='propose_sync_retry' then
    if not ai_private.exact_keys(input,array['job_id']) then raise exception 'Tarefa inválida' using errcode='22023'; end if;
    if lock_rows then perform from public.sync_jobs where organization_id=org and id=(input->>'job_id')::uuid for update; end if;
    select to_jsonb(j)-'organization_id'-'payload' into source from public.sync_jobs j
      where j.organization_id=org and j.id=(input->>'job_id')::uuid;
    if source is null then raise exception 'Tarefa indisponível' using errcode='42501'; end if;
    permission:='sync.retry';preview:=jsonb_build_object('title','Reprocessar sincronização','scope',input->>'job_id','affected',1,
      'changes',jsonb_build_array(jsonb_build_object('label','Situação','before',source->>'status','after','pending')),
      'effect','A tarefa voltará para a fila de sincronização.');
  elsif tool_name='propose_sync_resolution' then
    if not ai_private.exact_keys(input,array['conflict_id','resolution','expected_source_version'])
      or input->>'resolution' not in('central','external') then raise exception 'Conflito inválido' using errcode='22023'; end if;
    if lock_rows then perform from public.sync_conflicts where organization_id=org and id=(input->>'conflict_id')::uuid for update; end if;
    select to_jsonb(c)-'organization_id' into source from public.sync_conflicts c
      where c.organization_id=org and c.id=(input->>'conflict_id')::uuid;
    if source is null then raise exception 'Conflito indisponível' using errcode='42501'; end if;
    permission:='sync.resolve';reinforced:=input->>'resolution'='external';
    preview:=jsonb_build_object('title','Resolver conflito de sincronização','scope',input->>'conflict_id','affected',1,
      'changes',jsonb_build_array(jsonb_build_object('label','Fonte vencedora','before','conflito','after',input->>'resolution')),
      'effect',case when input->>'resolution'='external' then 'O estoque central será ajustado para o valor externo.'
        else 'O valor central será reenviado ao canal.' end,'destructive',input->>'resolution'='external');
  elsif tool_name='propose_warehouse_create' then
    if not ai_private.exact_keys(input,array['name']) or nullif(btrim(input->>'name'),'') is null or length(input->>'name')>120 then
      raise exception 'Depósito inválido' using errcode='22023'; end if;
    if lock_rows then perform pg_advisory_xact_lock(3104,hashtext(org::text)); end if;
    select coalesce(jsonb_agg(to_jsonb(w)-'organization_id' order by w.id),'[]') into source from public.warehouses w
      where w.organization_id=org and lower(btrim(w.name))=lower(btrim(input->>'name'));
    permission:='inventory.transfer';preview:=jsonb_build_object('title','Criar depósito','scope',btrim(input->>'name'),'affected',1,
      'changes',jsonb_build_array(jsonb_build_object('label','Depósito','before',source,'after',btrim(input->>'name'))),
      'effect','O depósito será criado ou o registro existente será reutilizado.');
  elsif tool_name='propose_bin_assignment' then
    if not ai_private.exact_keys(input,array['variation_id','warehouse_id','bin_code']) or nullif(btrim(input->>'bin_code'),'') is null
      or length(input->>'bin_code')>120 then raise exception 'Endereço inválido' using errcode='22023'; end if;
    variation:=(input->>'variation_id')::uuid;warehouse:=(input->>'warehouse_id')::uuid;
    if not exists(select from public.variations where organization_id=org and id=variation) or
      not exists(select from public.warehouses where organization_id=org and id=warehouse) then
      raise exception 'SKU ou depósito indisponível' using errcode='42501'; end if;
    if lock_rows then perform from public.sku_locations where organization_id=org and variation_id=variation and warehouse_id=warehouse for update; end if;
    select to_jsonb(s)-'organization_id' into source from public.sku_locations s
      where s.organization_id=org and s.variation_id=variation and s.warehouse_id=warehouse;
    source:=coalesce(source,'null'::jsonb);permission:='inventory.transfer';
    preview:=jsonb_build_object('title','Definir endereço de estoque','scope',concat(variation,' · ',warehouse),'affected',1,
      'changes',jsonb_build_array(jsonb_build_object('label','Endereço','before',source->>'bin','after',btrim(input->>'bin_code'))),
      'effect','O endereço interno do SKU será atualizado.');
  else raise exception 'Ferramenta de ação indisponível' using errcode='22023';
  end if;
  return jsonb_build_object('permission',permission,'parameters',case when tool_name='propose_price_change'
      then jsonb_build_object('changes',items) when tool_name='propose_listing_change' then jsonb_build_object('commands',items) else input end,
    'source_hash',ai_private.action_digest(source),'preview',preview,'reinforced',reinforced,'affected',affected);
exception when invalid_text_representation or numeric_value_out_of_range or check_violation then
  raise exception 'Parâmetros operacionais inválidos' using errcode='22023';
end $$;

create function public.ai_prepare_operational_action(org uuid,chat uuid,actor uuid,model_name text,tool_name text,
  params jsonb,operation_key uuid) returns uuid language plpgsql security definer set search_path='' as $$
declare contract jsonb;
begin
  contract:=ai_private.action_contract(org,tool_name,params,false);
  return public.ai_propose_action(org,chat,actor,model_name,ai_private.proposal_tool_name(tool_name),contract->>'permission',
    contract->'parameters',contract->'preview',contract->>'source_hash',operation_key,clock_timestamp()+interval '15 minutes',
    (contract->>'reinforced')::boolean,array[contract->>'permission'],true);
end $$;

create function public.ai_execute_operational_action(proposal uuid,exact_hash text,reinforce boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.ai_action_proposals; contract jsonb; claim text; tool_name text; params jsonb; result jsonb; affected integer;
  token uuid; token_hash text; ids uuid[]; failure text; saved uuid;
begin
  select * into p from public.ai_action_proposals where id=proposal and actor_id=auth.uid() for update;
  if not found then raise exception 'Action not authorized' using errcode='42501'; end if;
  if p.proposal_hash is distinct from exact_hash or (p.reinforced and reinforce is not true) then
    raise exception 'Exact confirmation required' using errcode='22023';
  end if;
  if p.status in('succeeded','failed') then
    select jsonb_build_object('status',case when p.status='succeeded' and p.tool='listing_change' then 'pending_external' else p.status end,
      'affected',e.affected_count,'error_code',e.error_code) into result
      from public.ai_action_executions e where e.proposal_id=p.id;
    return result;
  end if;
  if p.status='proposed' then perform public.ai_confirm_action(p.id,exact_hash,reinforce); end if;
  select * into p from public.ai_action_proposals where id=proposal for update;
  tool_name:=ai_private.model_tool_name(p.tool);params:=p.parameters;
  if tool_name is null then raise exception 'Ferramenta de ação indisponível' using errcode='22023'; end if;
  contract:=ai_private.action_contract(p.organization_id,tool_name,params,true);
  claim:=public.ai_claim_action(p.id,contract->>'source_hash');
  if claim<>'running' then return jsonb_build_object('status',claim,'affected',0); end if;
  affected:=(contract->>'affected')::integer;
  begin
    if tool_name='propose_inventory_command' then
      if params->>'operation'='transfer' then
        perform public.stock_transfer(p.organization_id,(params->>'variation_id')::uuid,
          (params->>'warehouse_id')::uuid,(params->>'destination_warehouse_id')::uuid,(params->>'quantity')::integer,
          p.idempotency_key::text,params->>'reason');
      elsif params->>'operation'='receipt' then
        perform public.stock_receipt(p.organization_id,(params->>'variation_id')::uuid,
          (params->>'warehouse_id')::uuid,(params->>'quantity')::integer,(params->>'unit_cost_minor')::numeric,
          params->>'receipt_source',p.idempotency_key::text,params->>'reason');
      elsif params->>'operation' in('damage','repair','incoming','in_transit') then
        perform public.stock_reclassify(p.organization_id,(params->>'variation_id')::uuid,
          (params->>'warehouse_id')::uuid,params->>'operation',(params->>'quantity')::integer,p.idempotency_key::text,params->>'reason');
      else
        perform public.apply_inventory_command(p.organization_id,(params->>'variation_id')::uuid,
          (params->>'warehouse_id')::uuid,params->>'operation',(params->>'quantity')::integer,p.idempotency_key::text,
          p.actor_id,params->>'reason',null,nullif(params->>'reservation_id','')::uuid);
      end if;
      if not exists(select from public.stock_movements where organization_id=p.organization_id
        and idempotency_key=p.idempotency_key::text) then raise exception 'Leitura de verificação falhou' using errcode='40001'; end if;
    elsif tool_name='propose_catalog_save' then
      saved:=public.save_catalog_item(p.organization_id,jsonb_strip_nulls(jsonb_build_object('product_id',params->'product_id',
        'variation_id',params->'variation_id','produto',params->>'name','sku',params->>'sku','ean',params->'ean',
        'custo_centavos',params->'cost_minor','minimo',params->'minimum_stock','reposicao',params->'reorder_point','maximo',params->'maximum_stock')));
      if not exists(select from public.variations v join public.products product
          on(product.organization_id,product.id)=(v.organization_id,v.product_id)
        where v.organization_id=p.organization_id and v.id=saved and v.sku=btrim(params->>'sku')
          and product.name=btrim(params->>'name')) then raise exception 'Leitura de verificação falhou' using errcode='40001'; end if;
    elsif tool_name='propose_order_note' then
      saved:=public.add_order_note(p.organization_id,(params->>'order_id')::uuid,params->>'note');
      if not exists(select from public.order_notes n where n.organization_id=p.organization_id and n.id=saved
        and n.order_id=(params->>'order_id')::uuid and n.body=btrim(params->>'note')) then
        raise exception 'Leitura de verificação falhou' using errcode='40001'; end if;
    elsif tool_name='propose_mapping_change' then
      perform public.set_listing_mapping(p.organization_id,params->>'channel',(params->>'account_id')::uuid,
        params->>'external_listing_id',params->>'external_variation_id',nullif(params->>'variation_id','')::uuid,params->>'reason');
      if (nullif(params->>'variation_id','') is null and exists(select from public.listing_mappings m
          where (m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id)=
            (p.organization_id,params->>'channel',(params->>'account_id')::uuid,params->>'external_listing_id',params->>'external_variation_id')))
        or (nullif(params->>'variation_id','') is not null and not exists(select from public.listing_mappings m
          where (m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id,m.variation_id)=
            (p.organization_id,params->>'channel',(params->>'account_id')::uuid,params->>'external_listing_id',
              params->>'external_variation_id',(params->>'variation_id')::uuid))) then
        raise exception 'Leitura de verificação falhou' using errcode='40001'; end if;
    elsif tool_name='propose_mapping_resolution' then
      if jsonb_typeof(params->'suggestion_ids')='array' then
        select array_agg(value::uuid) into ids from jsonb_array_elements_text(params->'suggestion_ids') value;
      else select array_agg(value::uuid) into ids from regexp_split_to_table(params->>'suggestion_ids',',') value; end if;
      if params->>'decision'='map' then result:=public.resolve_listing_mappings(p.organization_id,ids,'map',nullif(params->>'variation_id','')::uuid);
      else result:=public.resolve_listing_mappings(p.organization_id,ids,'reject'); end if;
      if (result->>'affected')::integer<>affected or exists(select from public.listing_mapping_suggestions s
        where s.organization_id=p.organization_id and s.id=any(ids)
          and s.status<>case when params->>'decision'='map' then 'resolved' else 'rejected' end) then
        raise exception 'Leitura de verificação falhou' using errcode='40001'; end if;
    elsif tool_name='propose_price_change' then
      result:=public.preview_price_change(p.organization_id,params->'changes');token:=(result->>'token')::uuid;token_hash:=result->>'hash';
      result:=public.apply_price_change(p.organization_id,token,token_hash);
      if (result->>'affected')::integer<>affected or
        (select count(*) from public.price_history h where h.organization_id=p.organization_id and h.preview_hash=token_hash)<>affected then
        raise exception 'Leitura de verificação falhou' using errcode='40001'; end if;
    elsif tool_name='propose_listing_change' then
      result:=public.preview_listing_bulk_command(p.organization_id,params->'commands');token:=(result->>'token')::uuid;token_hash:=result->>'hash';
      result:=public.apply_listing_bulk_command(p.organization_id,token,token_hash);
      if (result->>'affected')::integer<>affected or (select count(*) from public.listing_commands command
        where command.organization_id=p.organization_id and command.idempotency_key like token::text||':%')<>affected then
        raise exception 'Leitura de verificação falhou' using errcode='40001'; end if;
    elsif tool_name='propose_sync_retry' then
      perform public.retry_sync_job(p.organization_id,(params->>'job_id')::uuid);
      if not exists(select from public.sync_jobs job where job.organization_id=p.organization_id
        and job.id=(params->>'job_id')::uuid and job.status='pending') then
        raise exception 'Leitura de verificação falhou' using errcode='40001'; end if;
    elsif tool_name='propose_sync_resolution' then
      perform public.resolve_sync_conflict(p.organization_id,(params->>'conflict_id')::uuid,
        params->>'resolution',(params->>'expected_source_version')::bigint);
      if not exists(select from public.sync_conflicts conflict where conflict.organization_id=p.organization_id
        and conflict.id=(params->>'conflict_id')::uuid and conflict.status='resolved' and conflict.resolution=params->>'resolution') then
        raise exception 'Leitura de verificação falhou' using errcode='40001'; end if;
    elsif tool_name='propose_warehouse_create' then
      saved:=public.create_stock_warehouse(p.organization_id,params->>'name');
      if not exists(select from public.warehouses warehouse where warehouse.organization_id=p.organization_id
        and warehouse.id=saved and lower(btrim(warehouse.name))=lower(btrim(params->>'name'))) then
        raise exception 'Leitura de verificação falhou' using errcode='40001'; end if;
    elsif tool_name='propose_bin_assignment' then
      perform public.assign_stock_bin(p.organization_id,(params->>'variation_id')::uuid,
        (params->>'warehouse_id')::uuid,params->>'bin_code');
      if not exists(select from public.sku_locations location where location.organization_id=p.organization_id
        and location.variation_id=(params->>'variation_id')::uuid and location.warehouse_id=(params->>'warehouse_id')::uuid
        and location.bin=btrim(params->>'bin_code')) then
        raise exception 'Leitura de verificação falhou' using errcode='40001'; end if;
    else raise exception 'Ferramenta de ação indisponível' using errcode='22023'; end if;
    result:=case when tool_name='propose_listing_change' then jsonb_build_object('status','pending_external','affected',affected,
      'message','Comandos aceitos; confirmação externa pendente') else jsonb_build_object('status','succeeded','affected',affected) end;
  exception when others then
    failure:=case when sqlstate='40001' then 'verification_failed' else 'internal_error' end;
    perform public.ai_finish_action(p.id,0,failure);
    return jsonb_build_object('status','failed','affected',0,'error_code',failure);
  end;
  perform public.ai_finish_action(p.id,affected,null);
  return result;
end $$;

create function ai_private.action_contract(org uuid, tool_name text, input jsonb, lock_rows boolean default false)
returns jsonb language plpgsql set search_path='' as $$
declare permission text; source jsonb; preview jsonb; affected integer:=1; reinforced boolean:=false;
  op text; variation uuid; warehouse uuid; destination uuid; quantity integer; balance public.stock_balances;
  destination_balance public.stock_balances; items jsonb; ids uuid[];
begin
  if jsonb_typeof(input)<>'object' or pg_column_size(input)>262144 then
    raise exception 'Parâmetros operacionais inválidos' using errcode='22023'; end if;
  if tool_name='propose_inventory_command' then
    if not ai_private.exact_keys(input,array['operation','variation_id','warehouse_id','quantity','reason',
      'destination_warehouse_id','reservation_id','unit_cost_minor','receipt_source']) then
      raise exception 'Parâmetros de estoque inválidos' using errcode='22023'; end if;
    op:=input->>'operation';variation:=(input->>'variation_id')::uuid;warehouse:=(input->>'warehouse_id')::uuid;
    destination:=nullif(input->>'destination_warehouse_id','')::uuid;quantity:=(input->>'quantity')::integer;
    if op not in('adjust_in','adjust_out','transfer','receipt','damage','repair','incoming','in_transit',
      'reserve','release','capture','sale') or quantity not between 1 and 2147483647
      or nullif(btrim(input->>'reason'),'') is null or length(input->>'reason')>500
      or op='transfer' and (destination is null or destination=warehouse)
      or op<>'transfer' and destination is not null
      or (op in('release','capture')) <> (nullif(input->>'reservation_id','') is not null)
      or op='receipt' and ((input->>'unit_cost_minor')::numeric<0 or input->>'receipt_source' not in('purchase','incoming','in_transit'))
      or op<>'receipt' and (input->>'unit_cost_minor' is not null or input->>'receipt_source' is not null) then
      raise exception 'Parâmetros de estoque inválidos' using errcode='22023'; end if;
    if lock_rows then perform from public.stock_balances b where b.organization_id=org and b.variation_id=variation
      and b.warehouse_id in(warehouse,destination) order by b.warehouse_id for update;
      if nullif(input->>'reservation_id','') is not null then perform from public.stock_reservations r
        where r.organization_id=org and r.id=(input->>'reservation_id')::uuid for update; end if;
    end if;
    select * into balance from public.stock_balances b where (b.organization_id,b.variation_id,b.warehouse_id)=(org,variation,warehouse);
    if not found then raise exception 'SKU ou depósito indisponível' using errcode='42501'; end if;
    if destination is not null then select * into destination_balance from public.stock_balances b
      where (b.organization_id,b.variation_id,b.warehouse_id)=(org,variation,destination); end if;
    if destination is not null and destination_balance.warehouse_id is null then raise exception 'Destino indisponível' using errcode='42501'; end if;
    permission:='inventory.'||case when op like 'adjust_%' then 'adjust' when op='transfer' then 'transfer'
      when op in('receipt','incoming','in_transit','repair') then 'receive' when op in('reserve','release') then 'reserve'
      when op in('capture','sale') then 'capture' else 'write_off' end;
    source:=jsonb_build_object('balance',to_jsonb(balance)-'organization_id',
      'destination',case when destination is null then null else to_jsonb(destination_balance)-'organization_id' end,
      'reservation',case when nullif(input->>'reservation_id','') is null then null else
        (select to_jsonb(r)-'organization_id' from public.stock_reservations r where r.organization_id=org
          and r.id=(input->>'reservation_id')::uuid) end);
    preview:=jsonb_build_object('title','Movimentação de estoque','scope',
      concat((select sku from public.variations where organization_id=org and id=variation),' · ',
        (select name from public.warehouses where organization_id=org and id=warehouse)),
      'affected',1,'changes',jsonb_build_array(jsonb_build_object('label','Disponível','before',balance.available,
        'after',case when op in('adjust_in','receipt','repair','release') then balance.available+quantity
          when op in('adjust_out','transfer','damage','reserve','capture','sale') then balance.available-quantity
          else balance.available end)),
      'effect','O livro central de estoque será alterado por uma operação idempotente.',
      'external_effect','Os canais vinculados serão sincronizados depois da confirmação central.',
      'destructive',op in('adjust_out','damage','capture','sale'));
    reinforced:=quantity>20 or op in('adjust_out','damage','capture','sale');
  elsif tool_name='propose_catalog_save' then
    if not ai_private.exact_keys(input,array['product_id','variation_id','sku','name','ean','cost_minor','minimum_stock','reorder_point','maximum_stock'])
      or nullif(btrim(input->>'sku'),'') is null or nullif(btrim(input->>'name'),'') is null then
      raise exception 'Catálogo inválido' using errcode='22023'; end if;
    variation:=nullif(input->>'variation_id','')::uuid;
    if variation is not null and not exists(select from public.variations where organization_id=org and id=variation) then
      raise exception 'Variação indisponível' using errcode='42501'; end if;
    if lock_rows then perform pg_advisory_xact_lock(3103,hashtext(org::text));
      if variation is not null then perform from public.variations where organization_id=org and id=variation for update; end if; end if;
    permission:='catalog.write';
    source:=coalesce((select jsonb_build_object('product',to_jsonb(p)-'organization_id','variation',to_jsonb(v)-'organization_id')
      from public.variations v join public.products p on(p.organization_id,p.id)=(v.organization_id,v.product_id)
      where v.organization_id=org and v.id=variation),'null'::jsonb);
    preview:=jsonb_build_object('title',case when variation is null then 'Criar item do catálogo' else 'Editar item do catálogo' end,
      'scope',input->>'sku','affected',1,'changes',jsonb_build_array(jsonb_build_object('label','Produto','before',source,'after',input)),
      'effect','O produto e a variação serão salvos no catálogo central.');
  elsif tool_name='propose_order_note' then
    if not ai_private.exact_keys(input,array['order_id','note']) or nullif(btrim(input->>'note'),'') is null
      or length(input->>'note')>2000 then raise exception 'Nota inválida' using errcode='22023'; end if;
    if lock_rows then perform from public.orders where organization_id=org and id=(input->>'order_id')::uuid for update; end if;
    select jsonb_build_object('id',id,'status',status,'updated_at',updated_at) into source from public.orders
      where organization_id=org and id=(input->>'order_id')::uuid;
    if source is null then raise exception 'Pedido indisponível' using errcode='42501'; end if;
    permission:='orders.write';preview:=jsonb_build_object('title','Adicionar nota ao pedido','scope',input->>'order_id','affected',1,
      'changes',jsonb_build_array(jsonb_build_object('label','Nota interna','before',null,'after',input->>'note')),
      'effect','A nota ficará no histórico interno do pedido.');
  elsif tool_name='propose_mapping_change' then
    if not ai_private.exact_keys(input,array['channel','account_id','external_listing_id','external_variation_id','variation_id','reason'])
      or input->>'channel' not in('ML','Shopee') or nullif(btrim(input->>'reason'),'') is null then
      raise exception 'Vínculo inválido' using errcode='22023'; end if;
    if lock_rows then perform from public.listing_mappings where organization_id=org and channel=input->>'channel'
      and account_id=(input->>'account_id')::uuid and external_listing_id=input->>'external_listing_id'
      and external_variation_id=input->>'external_variation_id' for update; end if;
    if not exists(select from public.listing_variations where organization_id=org and channel=input->>'channel'
      and account_id=(input->>'account_id')::uuid and external_listing_id=input->>'external_listing_id'
      and external_variation_id=input->>'external_variation_id') or (nullif(input->>'variation_id','') is not null and
      not exists(select from public.variations where organization_id=org and id=(input->>'variation_id')::uuid)) then
      raise exception 'Vínculo indisponível' using errcode='42501'; end if;
    select to_jsonb(m)-'organization_id' into source from public.listing_mappings m where m.organization_id=org
      and m.channel=input->>'channel' and m.account_id=(input->>'account_id')::uuid
      and m.external_listing_id=input->>'external_listing_id' and m.external_variation_id=input->>'external_variation_id';
    source:=coalesce(source,'null'::jsonb);permission:='mappings.write';
    preview:=jsonb_build_object('title',case when nullif(input->>'variation_id','') is null then 'Desvincular anúncio' else 'Vincular anúncio' end,
      'scope',concat(input->>'channel',' · ',input->>'external_listing_id'),'affected',1,
      'changes',jsonb_build_array(jsonb_build_object('label','Variação vinculada','before',source->>'variation_id','after',input->>'variation_id')),
      'effect','O vínculo entre o anúncio e o catálogo será alterado.','destructive',nullif(input->>'variation_id','') is null);
    reinforced:=nullif(input->>'variation_id','') is null;
  elsif tool_name='propose_mapping_resolution' then
    if not ai_private.exact_keys(input,array['suggestion_ids','variation_id','decision']) or input->>'decision' not in('map','reject') then
      raise exception 'Resolução inválida' using errcode='22023'; end if;
    select array_agg(value::uuid) into ids from regexp_split_to_table(input->>'suggestion_ids',',') value;
    affected:=coalesce(cardinality(ids),0);
    if affected<1 or affected>100 or (select count(*) from public.listing_mapping_suggestions where organization_id=org and id=any(ids))<>affected then
      raise exception 'Sugestões indisponíveis' using errcode='42501'; end if;
    if lock_rows then perform from public.listing_mapping_suggestions where organization_id=org and id=any(ids) order by id for update; end if;
    select jsonb_agg(to_jsonb(s)-'organization_id' order by s.id) into source from public.listing_mapping_suggestions s
      where s.organization_id=org and s.id=any(ids);
    permission:=case when affected>1 then 'mappings.bulk_write' else 'mappings.write' end;reinforced:=affected>20 or input->>'decision'='reject';
    preview:=jsonb_build_object('title','Resolver vínculos sugeridos','scope','Sugestões selecionadas','affected',affected,
      'changes',jsonb_build_array(jsonb_build_object('label','Decisão','before','pendente','after',input->>'decision')),
      'effect','As sugestões serão resolvidas pelo caminho confiável de vínculos.','destructive',input->>'decision'='reject');
  else
    return ai_private.action_contract_batch(org,tool_name,input,lock_rows);
  end if;
  return jsonb_build_object('permission',permission,'parameters',input,'source_hash',ai_private.action_digest(source),
    'preview',preview,'reinforced',reinforced,'affected',affected);
exception when invalid_text_representation or numeric_value_out_of_range or check_violation then
  raise exception 'Parâmetros operacionais inválidos' using errcode='22023';
end $$;

revoke all on function ai_private.action_digest(jsonb),ai_private.exact_keys(jsonb,text[]),
  ai_private.proposal_tool_name(text),ai_private.model_tool_name(text),
  ai_private.action_contract_batch(uuid,text,jsonb,boolean),ai_private.action_contract(uuid,text,jsonb,boolean),
  public.ai_prepare_operational_action(uuid,uuid,uuid,text,text,jsonb,uuid),
  public.ai_execute_operational_action(uuid,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.ai_prepare_operational_action(uuid,uuid,uuid,text,text,jsonb,uuid) to service_role;
grant execute on function public.ai_execute_operational_action(uuid,text,boolean) to authenticated;
