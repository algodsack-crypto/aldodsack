create function public.authorize_sync_scheduler_key(candidate text)
returns boolean language plpgsql security definer set search_path='' as $$
declare authorized boolean:=false;
begin
  if candidate!~'^[a-f0-9]{64}$' or to_regclass('vault.decrypted_secrets') is null then return false;end if;
  execute 'select exists(select from vault.decrypted_secrets where name=any($1) and decrypted_secret=$2)'
    into authorized using array['sync_scheduler_key','sync_scheduler_previous_key'],candidate;
  return authorized;
end $$;

create or replace function public.configure_sync_scheduler(project_url text,scheduler_key text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare secret_id uuid;current_key text;previous_id uuid;status jsonb;
begin
  project_url:=rtrim(project_url,'/');
  if project_url!~'^https://[a-z0-9-]+[.]supabase[.]co$' or scheduler_key!~'^[a-f0-9]{64}$' then
    raise exception 'Configuração inválida: use a URL HTTPS do projeto e uma chave hexadecimal de 256 bits'
      using errcode='22023';
  end if;
  if to_regclass('cron.job') is null or to_regnamespace('net') is null
    or to_regclass('vault.decrypted_secrets') is null then
    raise exception 'Scheduler indisponível: habilite pg_cron, pg_net e supabase_vault no projeto'
      using errcode='55000';
  end if;
  execute 'select id from vault.decrypted_secrets where name=$1' into secret_id using 'project_url';
  if secret_id is null then
    execute 'select vault.create_secret($1,$2,$3)' using project_url,'project_url','URL do projeto para o scheduler';
  else
    execute 'select vault.update_secret($1,$2)' using secret_id,project_url;
  end if;
  secret_id:=null;
  execute 'select id,decrypted_secret from vault.decrypted_secrets where name=$1'
    into secret_id,current_key using 'sync_scheduler_key';
  if current_key is not null and current_key<>scheduler_key then
    execute 'select id from vault.decrypted_secrets where name=$1' into previous_id using 'sync_scheduler_previous_key';
    if previous_id is null then
      execute 'select vault.create_secret($1,$2,$3)'
        using current_key,'sync_scheduler_previous_key','Chave anterior do scheduler durante rotação';
    else
      execute 'select vault.update_secret($1,$2)' using previous_id,current_key;
    end if;
  end if;
  if secret_id is null then
    execute 'select vault.create_secret($1,$2,$3)' using scheduler_key,'sync_scheduler_key','Chave do scheduler';
  else
    execute 'select vault.update_secret($1,$2)' using secret_id,scheduler_key;
  end if;
  perform sync_private.install_sync_scheduler('project_url','sync_scheduler_key');
  status:=public.sync_scheduler_status();
  if not coalesce((status->>'installed')::boolean,false) then
    raise exception 'Scheduler não foi instalado: %',status using errcode='55000';
  end if;
  return status;
end $$;

create function public.finalize_sync_scheduler_rotation(candidate text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare current_key text;previous_id uuid;
begin
  execute 'select decrypted_secret from vault.decrypted_secrets where name=$1'
    into current_key using 'sync_scheduler_key';
  if candidate!~'^[a-f0-9]{64}$' or current_key is distinct from candidate then
    raise exception 'Rotação obsoleta: a chave atual não corresponde' using errcode='40001';end if;
  execute 'select id from vault.decrypted_secrets where name=$1' into previous_id using 'sync_scheduler_previous_key';
  if previous_id is not null then execute 'delete from vault.secrets where id=$1' using previous_id;end if;
  return public.sync_scheduler_status();
end $$;

create function public.rollback_sync_scheduler_rotation(candidate text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare current_key text;current_id uuid;previous_key text;previous_id uuid;status jsonb;
begin
  execute 'select id,decrypted_secret from vault.decrypted_secrets where name=$1'
    into current_id,current_key using 'sync_scheduler_key';
  execute 'select id,decrypted_secret from vault.decrypted_secrets where name=$1'
    into previous_id,previous_key using 'sync_scheduler_previous_key';
  if candidate!~'^[a-f0-9]{64}$' or current_key is distinct from candidate or previous_key is null then
    raise exception 'Rollback indisponível: rotação atual ou chave anterior não encontrada' using errcode='55000';end if;
  execute 'select vault.update_secret($1,$2)' using current_id,previous_key;
  execute 'delete from vault.secrets where id=$1' using previous_id;
  perform sync_private.install_sync_scheduler('project_url','sync_scheduler_key');
  status:=public.sync_scheduler_status();
  if not coalesce((status->>'installed')::boolean,false) then
    raise exception 'Rollback do scheduler falhou: %',status using errcode='55000';end if;
  return status;
end $$;

revoke all on function public.authorize_sync_scheduler_key(text),
  public.finalize_sync_scheduler_rotation(text),public.rollback_sync_scheduler_rotation(text)
  from public,anon,authenticated;
grant execute on function public.authorize_sync_scheduler_key(text),public.configure_sync_scheduler(text,text),
  public.finalize_sync_scheduler_rotation(text),public.rollback_sync_scheduler_rotation(text)
  to service_role;
