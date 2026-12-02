begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(54);

select has_table('public', t, t || ' exists')
from unnest(array['ai_conversations','ai_messages','ai_action_proposals','ai_action_executions']) t;
select to_regclass('public.ai_action_proposals') is not null as installed \gset
\if :installed
insert into auth.users(id) select md5(u)::uuid from unnest(array['operator','viewer','outsider']) u;
insert into organizations values (md5('org')::uuid,'A'), (md5('other')::uuid,'B');
insert into organization_members(organization_id,user_id,role) values
  (md5('org')::uuid,md5('operator')::uuid,'member'),
  (md5('org')::uuid,md5('viewer')::uuid,'viewer'),
  (md5('other')::uuid,md5('outsider')::uuid,'owner');

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('operator')::uuid::text,true);
insert into ai_conversations(organization_id,title) values(md5('org')::uuid,'Catálogo') returning id as chat \gset
insert into ai_messages(organization_id,conversation_id,role,content)
values(md5('org')::uuid,:'chat','user','Conferir catálogo');
select throws_ok(format('insert into ai_messages(organization_id,conversation_id,role,content)
  values(md5(''other'')::uuid,%L,''user'',''foreign'')',:'chat'),'42501',null,'foreign message denied');
select set_config('request.jwt.claim.sub',md5('viewer')::uuid::text,true);
select is((select count(*) from ai_messages),0::bigint,'unclassified personal chat is private');
select throws_ok($$insert into ai_conversations(organization_id,title) values(md5('org')::uuid,'X')$$,
  '42501',null,'viewer cannot write history');

reset role;
-- Each helper calls the public RPC with the current SQL role.
-- Pass the tenant-scoped conversation selected by the requesting actor.
select set_config('test.chat',:'chat',true);
create function pg_temp.propose(key text, permission text default 'catalog.write', ttl interval default interval '10 min',
  params jsonb default '{"quantity":1}', reinforced boolean default false) returns uuid language sql as $$
  select public.ai_propose_action(md5('org')::uuid,current_setting('test.chat')::uuid,
    md5('operator')::uuid,'model-a','catalog.update_product',permission,params,'{"affected":1}',repeat('a',64),md5(key)::uuid,
    now()+ttl,reinforced)
$$;
set local role service_role;
select pg_temp.propose('ok') as proposal \gset
select is((select required_permission from public.ai_action_proposals where id=:'proposal'),
  'catalog.write','executor can retrieve the frozen tool permission and dispatch envelope');
select throws_ok(format('select ai_claim_action(%L,%L)',:'proposal',repeat('a',64)),
  '55000',null,'proposal alone cannot authorize dispatch');
select is(pg_temp.propose('ok'),:'proposal'::uuid,'identical preparation is idempotent');
select throws_ok($$select pg_temp.propose('ok',params=>'{"quantity":2}')$$,'23505',null,'conflicting key rejected');
select throws_ok($$select pg_temp.propose('price','pricing.bulk_write')$$,'42501',null,'operator lacks bulk pricing');
select throws_ok($$select pg_temp.propose('secret',params=>'{"data":[{"refresh_token":"fake"}]}')$$,
  '22023',null,'credential fields rejected before persistence');
select pg_temp.propose('stale') as stale, pg_temp.propose('failure') as failure,
  pg_temp.propose('reinforced',reinforced=>true) as reinforced,
  pg_temp.propose('revoked') as revoked \gset
reset role;
select throws_ok($$update ai_action_proposals set parameters='{}'$$,'55000',null,'frozen proposal fields are immutable');
select throws_ok($$update ai_action_proposals set proposal_hash=repeat('f',64)$$,'55000',null,'stored hash cannot be replaced');
select throws_ok($$update ai_action_proposals set source_hash=repeat('f',64)$$,'55000',null,'source digest cannot be replaced');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('operator')::uuid::text,true);
select throws_ok($$select pg_temp.propose('forged')$$,'42501',null,'client cannot attest its own preview');
select throws_ok(format('select ai_finish_action(%L,1,null)',:'proposal'),'42501',null,'client cannot forge an outcome');
select is((select count(*) from ai_action_executions),0::bigint,'preparation has no execution');
create function pg_temp.confirm(p uuid, reinforced boolean default false) returns text language sql as $$
  select public.ai_confirm_action(p,(select proposal_hash from public.ai_action_proposals where id=p),reinforced)
$$;
select throws_ok(format('select ai_confirm_action(%L,null,false)',:'proposal'),'22023',null,'missing exact hash rejected');
select throws_ok(format('select ai_confirm_action(%L,%L,false)',:'proposal',repeat('0',64)),
  '22023',null,'wrong exact hash rejected');
select throws_ok(format('select pg_temp.confirm(%L)',:'reinforced'),'22023',null,'reinforcement required');
select is(pg_temp.confirm(:'reinforced',true),'confirmed','reinforced confirmation accepted');
select is(pg_temp.confirm(:'proposal'),'confirmed','actor confirms exact preview');
select throws_ok(format('select pg_temp.confirm(%L)',:'proposal'),'55000',null,'second confirmation refused');
select pg_temp.confirm(:'stale'),pg_temp.confirm(:'failure'),pg_temp.confirm(:'revoked');
select throws_ok(format('select ai_claim_action(%L,%L)',:'proposal',repeat('a',64)),
  '42501',null,'client cannot claim work or attest source freshness');
select throws_ok($$update ai_action_proposals set status='confirmed'$$,'42501',null,'client cannot forge confirmation');
set local role service_role;
select is(ai_claim_action(:'stale',repeat('b',64)),'stale','changed source invalidates consent at dispatch');
select is(ai_claim_action(:'proposal',repeat('a',64)),'running','trusted executor claims once');
select throws_ok(format('select ai_claim_action(%L,%L)',:'proposal',repeat('a',64)),'55000',null,'duplicate dispatch refused');
select ai_finish_action(:'proposal',2,null);
select ai_finish_action(:'proposal',2,null);
select throws_ok(format('select ai_finish_action(%L,5,null)',:'proposal'),'55000',null,'verified outcome cannot be rewritten');
select ai_claim_action(:'failure',repeat('a',64));
select ai_finish_action(:'failure',0,'provider_error');
reset role;
update organization_members set business_role='viewer' where user_id=md5('operator')::uuid;
set local role service_role;
select lives_ok(format('select ai_claim_action(%L,%L)',:'revoked',repeat('a',64)),'dispatch refusal commits normally');
select is((select status from ai_action_proposals where id=:'revoked'),'denied','revoked consent is terminal');
select throws_ok(format('select ai_claim_action(%L,%L)',:'revoked',repeat('a',64)),'55000',null,'refusal cannot be retried');
reset role;
update organization_members set business_role='operator' where user_id=md5('operator')::uuid;
set local role service_role;
-- Anchor the short TTL to wall time even on slow CI hosts.
select ai_propose_action(md5('org')::uuid,:'chat',md5('operator')::uuid,'model-a','catalog.update_product','catalog.write',
  '{}','{}',repeat('a',64),gen_random_uuid(),clock_timestamp()+interval '100 ms',false) as expired \gset
select ai_propose_action(md5('org')::uuid,:'chat',md5('operator')::uuid,'model-a','catalog.update_product','catalog.write',
  '{}','{}',repeat('a',64),gen_random_uuid(),clock_timestamp()+interval '200 ms',false) as lapse \gset
set local role authenticated;
select is(pg_temp.confirm(:'lapse'),'confirmed','fresh preview confirmed before deadline');
select pg_sleep(0.22);
set local role service_role;
select is(ai_claim_action(:'lapse',repeat('a',64)),'expired','dispatch checks deadline again after confirmation');
set local role authenticated;
select is(pg_temp.confirm(:'expired'),'expired','expired preview cannot be confirmed');
select is((select count(*) from ai_action_executions),2::bigint,'only successful claims create executions');
select is((select status from ai_action_proposals where id=:'stale'),'stale','staleness persists');
select set_config('request.jwt.claim.sub',md5('viewer')::uuid::text,true);
select throws_ok(format('select pg_temp.confirm(%L)',:'revoked'),'42501',null,'same-tenant peer cannot confirm for the actor');
select set_config('request.jwt.claim.sub',md5('outsider')::uuid::text,true);
select is((select count(*) from ai_conversations),0::bigint,'conversations isolated');
select is((select count(*) from ai_messages),0::bigint,'messages isolated');
select throws_ok(format('insert into ai_messages(organization_id,conversation_id,role,content)
  values(md5(''other'')::uuid,%L,''user'',''foreign'')',:'chat'),'42501',null,'writer cannot link own tenant to a foreign conversation');
select is((select count(*) from ai_action_proposals),0::bigint,'proposals isolated');
select is((select count(*) from ai_action_executions),0::bigint,'executions isolated');
select throws_ok(format('select pg_temp.confirm(%L)',:'revoked'),'42501',null,'foreign confirmation rejected');
reset role;
update organization_members set business_role='manager' where user_id=md5('operator')::uuid;
set local role service_role;
select lives_ok($$select pg_temp.propose('manager-price','pricing.bulk_write')$$,'manager can propose bulk pricing');
reset role;
update organization_members set business_role='administrator' where user_id=md5('operator')::uuid;
set local role service_role;
select lives_ok($$select pg_temp.propose('admin-manage','users.manage')$$,'administrator wildcard is honored');
reset role;
select results_eq(format('select action from organization_audit_log where details->>''proposal_id'' in (%L,%L,%L,%L)
    and action in (''ai.denied'',''ai.stale'',''ai.expired'') order by action',:'revoked',:'stale',:'expired',:'lapse'),
    array['ai.denied','ai.expired','ai.expired','ai.stale'],'each refusal records exactly one terminal audit event');
select is((select details->>'error_code' from organization_audit_log where action='ai.denied'
    and details->>'proposal_id'=:'revoked'),'permission_revoked','audited refusal explains the cause');
select results_eq($$select action from organization_audit_log where details->>'idempotency_key'=md5('ok')::uuid::text
  and actor_id=md5('operator')::uuid and organization_id=md5('org')::uuid and created_at is not null
  and details @> '{"model":"model-a","tool":"catalog.update_product","required_permission":"catalog.write","parameters":{"quantity":1}}'
  and length(details->>'proposal_hash')=64 order by id$$,
  array['ai.proposed','ai.confirmed','ai.running','ai.succeeded'],'complete ordered success audit');
select ok(exists(select from organization_audit_log where action='ai.failed'
  and details @> '{"error_code":"provider_error","affected_count":0}'),'failure audit records bounded outcome');
select is((select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relname in ('ai_conversations','ai_messages','ai_action_proposals','ai_action_executions')
    and c.relrowsecurity and not has_table_privilege('anon',c.oid,'SELECT')
    and not has_table_privilege('authenticated',c.oid,'DELETE,TRUNCATE')),4::bigint,'RLS and minimum table grants on all four tables');
select ok(not exists(select from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname like 'ai\_%' and has_function_privilege('anon',p.oid,'EXECUTE')),
  'anonymous has no lifecycle RPC grants');
\endif
select * from finish();
rollback;
