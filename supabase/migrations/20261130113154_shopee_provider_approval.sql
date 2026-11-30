create or replace function public.configure_provider_credentials(org uuid,provider text,public_id text,secret_value text,approved boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare project_url text;redirect text;secret_name text;secret_id uuid;existing jsonb;encryption_key text;payload jsonb;
begin
  if provider not in('ML','Shopee','MP') or length(btrim(coalesce(public_id,''))) not between 1 and 500
    or length(coalesce(secret_value,'')) not between 8 and 4000 then
    raise exception 'Credenciais inválidas' using errcode='22023';
  end if;
  if not exists(select 1 from public.organization_members m where m.organization_id=org
    and m.user_id=auth.uid() and m.role='owner') then
    raise exception 'Permissão insuficiente' using errcode='42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(org::text||':'||provider,0));
  if to_regclass('vault.decrypted_secrets') is null then
    raise exception 'Cofre de credenciais indisponível' using errcode='55000';
  end if;
  execute 'select decrypted_secret from vault.decrypted_secrets where name=$1'
    into project_url using 'project_url';
  if project_url is null or project_url!~'^https://[a-z0-9-]+[.]supabase[.]co$' then
    raise exception 'URL do projeto não configurada' using errcode='55000';
  end if;
  redirect:=rtrim(project_url,'/')||'/functions/v1/'||case provider when 'ML' then 'mercado-livre-oauth'
    when 'Shopee' then 'shopee-oauth' else 'mercado-pago-oauth' end;
  secret_name:='provider_'||replace(org::text,'-','_')||'_'||lower(provider);
  execute 'select id,decrypted_secret::jsonb from vault.decrypted_secrets where name=$1'
    into secret_id,existing using secret_name;
  encryption_key:=coalesce(existing->>'encryptionKey',encode(uuid_send(gen_random_uuid())||uuid_send(gen_random_uuid()),'base64'));
  payload:=case provider
    when 'Shopee' then jsonb_build_object('partnerId',btrim(public_id),'partnerKey',secret_value,'redirect',redirect,
      'host','https://partner.shopeemobile.com','verifiedAt',clock_timestamp(),'scopes',jsonb_build_array('shop'),
      'encryptionKey',encryption_key,'approved',false)
    else jsonb_build_object('clientId',btrim(public_id),'clientSecret',secret_value,'redirect',redirect,
      'encryptionKey',encryption_key,'approved',true)
  end;
  if secret_id is null then
    execute 'select vault.create_secret($1,$2,$3)' into secret_id using payload::text,secret_name,
      'Credenciais de integração armazenadas pelo aplicativo';
  else
    execute 'select vault.update_secret($1,$2)' using secret_id,payload::text;
  end if;
  insert into public.integration_provider_configurations(organization_id,channel,secret_name,redirect_uri,approved,configured_by)
    values(org,provider,secret_name,redirect,provider<>'Shopee',auth.uid())
    on conflict(organization_id,channel) do update set secret_name=excluded.secret_name,redirect_uri=excluded.redirect_uri,
      approved=excluded.approved,configured_by=excluded.configured_by,configured_at=clock_timestamp();
  return jsonb_build_object('channel',provider,'configured',true,'approved',provider<>'Shopee','redirectUri',redirect);
end $$;

create function public.set_shopee_provider_approval(org uuid,requested_approved boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare stored_name text;secret_id uuid;payload jsonb;
begin
  if not exists(select 1 from public.organization_members m where m.organization_id=org
    and m.user_id=auth.uid() and m.role='owner') then
    raise exception 'Permissão insuficiente' using errcode='42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(org::text||':Shopee',0));
  select c.secret_name into stored_name from public.integration_provider_configurations c
    where c.organization_id=org and c.channel='Shopee';
  if stored_name is null then raise exception 'Credenciais da Shopee não configuradas' using errcode='55000';end if;
  execute 'select id,decrypted_secret::jsonb from vault.decrypted_secrets where name=$1'
    into secret_id,payload using stored_name;
  if secret_id is null or payload is null then raise exception 'Credenciais da Shopee indisponíveis' using errcode='55000';end if;
  payload:=jsonb_set(payload,'{approved}',to_jsonb(requested_approved),true);
  execute 'select vault.update_secret($1,$2)' using secret_id,payload::text;
  update public.integration_provider_configurations c set approved=requested_approved,
    configured_by=auth.uid(),configured_at=clock_timestamp()
    where c.organization_id=org and c.channel='Shopee';
  return jsonb_build_object('channel','Shopee','configured',true,'approved',requested_approved);
end $$;

revoke all on function public.set_shopee_provider_approval(uuid,boolean) from public,anon,service_role;
grant execute on function public.set_shopee_provider_approval(uuid,boolean) to authenticated;
