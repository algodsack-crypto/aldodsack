begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(28);
\ir fixtures/inventory.psql
insert into organizations values (md5('other')::uuid,'Outra');
insert into marketplace_accounts(organization_id,channel,id,name)
select md5(org)::uuid,'ML',md5('account')::uuid,org from unnest(array['inv-org','other']) org;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select results_eq(
  'select organization_id, status from marketplace_accounts',
  $$values (md5('inv-org')::uuid, 'disconnected'::text)$$,
  'only the member organization account is visible with its default status'
);
select throws_ok('select token_ref from integration_token_refs','42501',null,'token references denied');
select throws_ok($q$select * from claim_sync_jobs('worker',1)$q$,'42501',null,'worker RPC denied');
reset role;
select ok(not has_function_privilege(client, signature, 'execute'),
          format('%s cannot execute %s', client, signature))
from (values ('anon'::name), ('authenticated')) roles(client)
cross join (values
  ('public.consume_oauth_state(uuid,text,uuid,text)'),
  ('public.record_integration_event(uuid,text,uuid,text)'),
  ('public.claim_sync_jobs(text,integer)'),
  ('public.finish_sync_job(uuid,integer,text,text)')
) functions(signature)
order by client, signature;
set local role service_role;
insert into integration_oauth(organization_id,channel,account_id,state_hash,expires_at)
select md5('inv-org')::uuid,'ML',md5('account')::uuid,repeat(c,64),now()+d from
(values ('a',interval '1 hour'),('b',interval '-1 hour')) v(c,d);
select is(consume_oauth_state(md5('other')::uuid,'ML',md5('account')::uuid,repeat('a',64)),false,'tenant binding');
select is(consume_oauth_state(md5('inv-org')::uuid,'ML',md5('account')::uuid,repeat('b',64)),false,'expired');
select is(consume_oauth_state(md5('inv-org')::uuid,'ML',md5('account')::uuid,repeat('a',64)),true,'first use');
select is(consume_oauth_state(md5('inv-org')::uuid,'ML',md5('account')::uuid,repeat('a',64)),false,'replay');
select is(record_integration_event(md5('inv-org')::uuid,'ML',md5('account')::uuid,'event'),true,'first delivery');
select is(record_integration_event(md5('inv-org')::uuid,'ML',md5('account')::uuid,'event'),false,'duplicate');
create temporary table claimed as select * from claim_sync_jobs('worker',1);
select is((select count(*) from claimed),1::bigint,'one queued job');
select is((select count(*) from claim_sync_jobs('other',1)),0::bigint,'no double claim');
select is((select finish_sync_job(id,attempt,'worker','retry') from claimed),true,'retry recorded');
select ok((select available_at > now() and status='queued' from sync_jobs),'backoff');
-- Use a separate event so the retry/backoff assertions above remain independent.
select record_integration_event(md5('inv-org')::uuid,'ML',md5('account')::uuid,'lease');
-- Isolate this scenario from elapsed wall time on the previous job's backoff.
reset role;
update sync_jobs set available_at='infinity' where id in (select id from claimed);
set local role service_role;
create temporary table first_lease as select * from claim_sync_jobs('repeat-worker',1);
reset role;
update sync_jobs set available_at=clock_timestamp()-interval '1 second'
where id in (select id from first_lease);
set local role service_role;
create temporary table next_lease as select * from claim_sync_jobs('repeat-worker',1);
select results_eq(
  'select id, worker_id, attempt from next_lease',
  'select id, worker_id, attempt+1 from first_lease',
  'same worker reclaims the same job with a new generation'
);
select is((select finish_sync_job(id,attempt,worker_id,'done') from first_lease),false,'stale completion denied');
select is((select finish_sync_job(id,attempt,worker_id,'retry') from first_lease),false,'stale retry denied');
select is((select j.status from sync_jobs j join next_lease n using (id)), 'running','reclaimed lease still running');
select is((select finish_sync_job(id,attempt,worker_id,'done') from next_lease),true,'new generation completes');
select is((select j.status from sync_jobs j join next_lease n using (id)), 'done','job completed');
select results_eq(
  'select outcome from sync_attempts where job_id in (select id from first_lease) order by attempt',
  $$values ('expired'::text), ('done'::text)$$,
  'attempt history preserves expiry and successful completion'
);
select * from finish();
rollback;
