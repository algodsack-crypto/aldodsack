begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;

select plan(28);
select has_function('public','configure_sync_scheduler',array['text','text'],'admin scheduler installer exists');
select has_function('public','sync_scheduler_status',array[]::text[],'scheduler status function exists');
select has_function('public','authorize_sync_scheduler_key',array['text'],'dual-key authorization function exists');
select has_function('public','finalize_sync_scheduler_rotation',array['text'],'rotation finalizer exists');
select has_function('public','rollback_sync_scheduler_rotation',array['text'],'rotation rollback exists');
select function_privs_are('public','configure_sync_scheduler',array['text','text'],
  'service_role',array['EXECUTE'],'only service role can reinstall scheduler');
select function_privs_are('public','sync_scheduler_status',array[]::text[],
  'service_role',array['EXECUTE'],'only service role can read scheduler status');
select function_privs_are('public','configure_sync_scheduler',array['text','text'],
  'anon',array[]::text[],'anonymous users cannot reinstall scheduler');
select function_privs_are('public','sync_scheduler_status',array[]::text[],
  'anon',array[]::text[],'anonymous users cannot read scheduler status');
select function_privs_are('public','configure_sync_scheduler',array['text','text'],
  'authenticated',array[]::text[],'authenticated users cannot reinstall scheduler');
select function_privs_are('public','sync_scheduler_status',array[]::text[],
  'authenticated',array[]::text[],'authenticated users cannot read scheduler status');
set local role service_role;
select is(sync_scheduler_status()->>'installed','false','status reports scheduler is not installed locally');
select ok((sync_scheduler_status()->'missing') ? 'cron','status identifies missing Cron dependency');
select throws_ok($$select configure_sync_scheduler('http://invalid','short')$$,'22023',null,
  'installer rejects invalid URL and key before touching Vault');
select throws_ok($$select configure_sync_scheduler('https://project.supabase.co',repeat('a',64))$$,'55000',null,
  'installer fails loudly when required hosted extensions are unavailable');
reset role;

create schema cron;
create table cron.job(jobid bigint generated always as identity primary key,jobname text unique,active boolean not null default true,
  schedule text,command text);
create function cron.schedule(name text,schedule text,command text) returns bigint language sql as $$
  insert into cron.job(jobname,schedule,command) values(name,schedule,command)
  on conflict(jobname) do update set schedule=excluded.schedule,command=excluded.command,active=true returning jobid
$$;
create schema net;
create function net.http_post(text,jsonb,jsonb,jsonb,integer) returns bigint language sql as $$select 1::bigint$$;
create schema vault;
create table vault.secrets(id uuid primary key,name text unique,decrypted_secret text);
create view vault.decrypted_secrets as select * from vault.secrets;
create function vault.create_secret(secret text,name text,description text) returns uuid language plpgsql as $$
declare created uuid:=gen_random_uuid();begin
  insert into vault.secrets values(created,name,secret);return created;
end $$;
create function vault.update_secret(secret_id uuid,new_secret text) returns void language sql as $$
  update vault.secrets set decrypted_secret=new_secret where id=secret_id
$$;

set local role service_role;
select is(configure_sync_scheduler('https://project.supabase.co',repeat('a',64))->>'installed','true',
  'first installation becomes operational');
select is(configure_sync_scheduler('https://project.supabase.co',repeat('b',64))->>'installed','true',
  'reinstallation remains operational');
select is(authorize_sync_scheduler_key(repeat('a',64)),true,'previous key remains valid during grace');
select is(authorize_sync_scheduler_key(repeat('b',64)),true,'current key is valid during grace');
select is(authorize_sync_scheduler_key(repeat('c',64)),false,'unknown key is rejected');
reset role;
select is((select count(*) from cron.job where jobname='aldodsack-sync-scheduler'),1::bigint,
  'reinstallation keeps exactly one active cron job');
select is((select decrypted_secret from vault.decrypted_secrets where name='sync_scheduler_key'),repeat('b',64),
  'reinstallation updates Vault to the matching generated key');
select is((select decrypted_secret from vault.decrypted_secrets where name='sync_scheduler_previous_key'),repeat('a',64),
  'reinstallation retains the previous key for grace');
set local role service_role;
select is(finalize_sync_scheduler_rotation(repeat('b',64))->>'installed','true',
  'health-confirmed rotation finalizes successfully');
select is(authorize_sync_scheduler_key(repeat('a',64)),false,'finalization revokes the previous key');
select is(configure_sync_scheduler('https://project.supabase.co',repeat('c',64))->>'installed','true',
  'a later rotation installs another key');
select is(rollback_sync_scheduler_rotation(repeat('c',64))->>'installed','true',
  'failed health check can roll back to the previous key and cron');
select is(authorize_sync_scheduler_key(repeat('b',64)),true,'rolled-back key remains authorized');
reset role;

select * from finish();
rollback;
