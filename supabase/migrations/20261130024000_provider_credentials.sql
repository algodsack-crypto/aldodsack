create table public.integration_provider_configurations(
  organization_id uuid not null references public.organizations(id) on delete cascade,
  channel text not null check(channel in('ML','Shopee','MP')),
  secret_name text not null unique check(secret_name~'^[a-z0-9_-]{1,120}$'),
  redirect_uri text not null check(redirect_uri~'^https://'),
  approved boolean not null default false,
  configured_by uuid not null references auth.users(id),
  configured_at timestamptz not null default clock_timestamp(),
  primary key(organization_id,channel)
);
alter table public.integration_provider_configurations enable row level security;
revoke all on public.integration_provider_configurations from public,anon,authenticated;

create function public.configure_provider_credentials(org uuid,provider text,public_id text,secret_value text,approved boolean default false)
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
      'encryptionKey',encryption_key,'approved',approved)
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
    values(org,provider,secret_name,redirect,case when provider='Shopee' then approved else true end,auth.uid())
    on conflict(organization_id,channel) do update set secret_name=excluded.secret_name,redirect_uri=excluded.redirect_uri,
      approved=excluded.approved,configured_by=excluded.configured_by,configured_at=clock_timestamp();
  return jsonb_build_object('channel',provider,'configured',true,'approved',case when provider='Shopee' then approved else true end,
    'redirectUri',redirect);
end $$;

create function public.get_provider_configuration(org uuid)
returns table(channel text,configured boolean,approved boolean,redirect_uri text)
language plpgsql stable security definer set search_path='' as $$
begin
  if not exists(select 1 from public.organization_members m where m.organization_id=org and m.user_id=auth.uid()) then
    raise exception 'Permissão insuficiente' using errcode='42501';
  end if;
  return query select channels.channel,c.organization_id is not null,coalesce(c.approved,false),c.redirect_uri
    from (values('ML'::text),('Shopee'::text),('MP'::text)) channels(channel)
    left join public.integration_provider_configurations c on(c.organization_id,c.channel)=(org,channels.channel)
    order by channels.channel;
end $$;

revoke all on function public.configure_provider_credentials(uuid,text,text,text,boolean),
  public.get_provider_configuration(uuid) from public,anon,service_role;
grant execute on function public.configure_provider_credentials(uuid,text,text,text,boolean),
  public.get_provider_configuration(uuid) to authenticated;
