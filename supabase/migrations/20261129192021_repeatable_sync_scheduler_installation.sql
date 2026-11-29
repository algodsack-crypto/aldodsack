create or replace function public.sync_scheduler_status()
returns jsonb language plpgsql security definer set search_path='' as $$
declare missing jsonb:='[]'::jsonb;secret_count integer:=0;job_exists boolean:=false;
begin
  if to_regclass('cron.job') is null or to_regprocedure('cron.schedule(text,text,text)') is null then
    missing:=missing||'"cron"'::jsonb;
  end if;
  if to_regnamespace('net') is null or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then
    missing:=missing||'"net"'::jsonb;
  end if;
  if to_regclass('vault.decrypted_secrets') is null then
    missing:=missing||'"vault"'::jsonb;
  else
    execute 'select count(distinct name) from vault.decrypted_secrets where name=any($1)'
      into secret_count using array['project_url','sync_scheduler_key'];
    if secret_count<>2 then missing:=missing||'"vault_secrets"'::jsonb;end if;
  end if;
  if to_regclass('cron.job') is not null then
    execute 'select exists(select from cron.job where jobname=$1 and active)' into job_exists
      using 'aldodsack-sync-scheduler';
  end if;
  return jsonb_build_object('installed',job_exists and jsonb_array_length(missing)=0,
    'job_name','aldodsack-sync-scheduler','missing',missing);
end $$;

create or replace function sync_private.install_sync_scheduler(url_secret_name text,key_secret_name text)
returns boolean language plpgsql security definer set search_path='' as $$
declare available integer;command text;
begin
  if url_secret_name!~'^[a-zA-Z0-9_-]{1,80}$' or key_secret_name!~'^[a-zA-Z0-9_-]{1,80}$' then
    raise exception 'Nome de segredo inválido' using errcode='22023';end if;
  if to_regclass('cron.job') is null or to_regprocedure('cron.schedule(text,text,text)') is null then
    raise exception 'Scheduler indisponível: habilite a extensão pg_cron' using errcode='55000';end if;
  if to_regnamespace('net') is null or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then
    raise exception 'Scheduler indisponível: habilite a extensão pg_net' using errcode='55000';end if;
  if to_regclass('vault.decrypted_secrets') is null then
    raise exception 'Scheduler indisponível: habilite a extensão supabase_vault' using errcode='55000';end if;
  execute 'select count(distinct name) from vault.decrypted_secrets where name=any($1)' into available
    using array[url_secret_name,key_secret_name];
  if available<>2 then
    raise exception 'Scheduler não configurado: grave project_url e sync_scheduler_key no Vault' using errcode='55000';end if;
  command:=format($command$select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name=%L)||'/functions/v1/sync-scheduler',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||
      (select decrypted_secret from vault.decrypted_secrets where name=%L)),body := '{}'::jsonb);$command$,
    url_secret_name,key_secret_name);
  execute 'select cron.schedule($1,$2,$3)' using 'aldodsack-sync-scheduler','* * * * *',command;
  return true;
end $$;

create function public.configure_sync_scheduler(project_url text,scheduler_key text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare secret_id uuid;status jsonb;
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
  execute 'select id from vault.decrypted_secrets where name=$1' into secret_id using 'sync_scheduler_key';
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

revoke all on function public.configure_sync_scheduler(text,text),public.sync_scheduler_status()
  from public,anon,authenticated;
grant execute on function public.configure_sync_scheduler(text,text),public.sync_scheduler_status()
  to service_role;
