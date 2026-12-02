begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(28);

insert into organizations values(md5('scopes')::uuid,'Scoped AI');
insert into auth.users(id) select md5(u)::uuid from unnest(array['admin','manager','operator','viewer']) u;
insert into organization_members(organization_id,user_id,business_role)
select md5('scopes')::uuid,md5(u)::uuid,r::business_role
from (values ('admin','administrator'),('manager','manager'),('operator','operator'),('viewer','viewer')) t(u,r);

create function pg_temp.login(u text) returns text language sql as $$
  select set_config('request.jwt.claim.sub',md5(u)::uuid::text,true)
$$;
create function pg_temp.chat(u text) returns uuid language sql as $$
  select id from public.ai_conversations where created_by=md5(u)::uuid
$$;
create function pg_temp.proposal(u text, perm text, params jsonb) returns uuid language sql as $$
  select public.ai_propose_action(md5('scopes')::uuid,pg_temp.chat(u),md5(u)::uuid,
    'model','settings.update',perm,params,'{}',repeat('a',64),gen_random_uuid(),now()+interval '1h',false)
$$;
set local role authenticated;
select pg_temp.login('admin');
insert into ai_conversations(organization_id,title) values(md5('scopes')::uuid,'Admin') returning id as adminchat \gset
select throws_ok(format('insert into ai_messages(organization_id,conversation_id,role,content)
  values(md5(''scopes'')::uuid,%L,''assistant'',''forged'')',:'adminchat'),'42501',null,'client cannot impersonate the assistant');
select throws_ok(format('select ai_append_assistant_message(%L,%L,%L,%L,array[%L],false)',
  md5('scopes')::uuid,:'adminchat',md5('admin')::uuid,'forged','catalog.read'),'42501',null,'client cannot call trusted assistant path');
select pg_temp.login('operator');
insert into ai_conversations(organization_id,title) values(md5('scopes')::uuid,'Profile') returning id as profilechat \gset
reset role;
select lives_ok($$select pg_temp.proposal('operator','settings.profile',
  jsonb_build_object('target_user_id',md5('operator')::uuid,'display_name','New name'))$$,'operator may propose own profile edit');
select throws_ok($$select pg_temp.proposal('operator','settings.profile',
  jsonb_build_object('target_user_id',md5('viewer')::uuid,'display_name','New name'))$$,'42501',null,'operator cannot target another profile');
select throws_ok($$select pg_temp.proposal('operator','settings.profile',
  jsonb_build_object('target_user_id',md5('operator')::uuid,'user_id',md5('viewer')::uuid,'display_name','New name'))$$,
  '42501',null,'profile authorization rejects ambiguous subject fields');
select throws_ok($$select pg_temp.proposal('admin','settings.profile','{}')$$,'42501',null,'even administrator must specify own profile target');
select pg_temp.proposal('admin','users.manage','{}') as adminproposal \gset
set local role authenticated;
select pg_temp.login('viewer');
select is((select count(*) from ai_conversations),0::bigint,'viewer cannot enumerate private or administrative titles');
select is((select count(*) from ai_action_proposals),0::bigint,'administrative and personal previews are hidden');
select pg_temp.login('manager');
select is((select count(*) from organization_audit_log where action like 'ai.%'),0::bigint,'audit cannot disclose hidden parameters');
reset role;
select has_column('public','ai_conversations','source_permissions','thread tracks trusted source permissions');
set local role authenticated;
select pg_temp.login('operator');
select ai_confirm_action(id,proposal_hash) from ai_action_proposals where conversation_id=:'profilechat';
set local role service_role;
select is(ai_claim_action(id,source_hash),'running','owner profile edit passes dispatch') from ai_action_proposals where conversation_id=:'profilechat';
set local role authenticated;
select pg_temp.login('admin');
insert into ai_conversations(organization_id,title,shared,source_permissions)
values(md5('scopes')::uuid,'Catalog',true,array['catalog.read']) returning id as sharedchat \gset
insert into ai_messages(organization_id,conversation_id,content) values(md5('scopes')::uuid,:'sharedchat','Check catalog');
select pg_temp.login('viewer');
select is((select count(*) from ai_conversations where id=:'sharedchat'),1::bigint,'viewer may read explicitly shared catalog context');
select is((select count(*) from ai_messages where conversation_id=:'sharedchat'),1::bigint,'catalog message inherits scope');
set local role service_role;
select throws_ok(format('select ai_propose_action(%L,%L,%L,%L,%L,%L,''{}'',''{}'',repeat(''a'',64),gen_random_uuid(),
  now()+interval ''1h'',false,null,false)',md5('scopes')::uuid,:'sharedchat',md5('admin')::uuid,'model','catalog.edit','catalog.write'),
  '22023',null,'unknown proposal sources cannot be published to a shared conversation');
select ai_append_assistant_message(md5('scopes')::uuid,:'sharedchat',md5('admin')::uuid,
  'Administrative preview',array['users.manage'],false);
reset role;
select is((select count(*) from ai_messages where conversation_id=:'sharedchat' and role='assistant'),1::bigint,'trusted adapter records assistant origin');
set local role authenticated;
select is((select count(*) from ai_conversations where id=:'sharedchat'),0::bigint,'adding restricted source hides previously shared title');
select is((select count(*) from ai_messages where conversation_id=:'sharedchat'),0::bigint,'viewer cannot recover restricted context through messages');
select pg_temp.login('admin');
select is((select count(*) from ai_messages where conversation_id=:'sharedchat'),2::bigint,'qualified reader retains full context');
reset role;
update organization_members set business_role='operator' where user_id=md5('admin')::uuid;
set local role authenticated;
select is((select count(*) from ai_messages where conversation_id=:'sharedchat'),0::bigint,'demotion hides previously visible sources from the author');
reset role;
update organization_members set business_role='administrator' where user_id=md5('admin')::uuid;
set local role service_role;
select ai_propose_action(md5('scopes')::uuid,:'sharedchat',md5('admin')::uuid,'model','catalog.edit','catalog.write',
  '{}','{}',repeat('a',64),gen_random_uuid(),now()+interval '1h',false,array['pricing.bulk_write'],false);
reset role;
select ok((select source_permissions @> array['catalog.read','users.manage','catalog.write','pricing.bulk_write']
  from ai_conversations where id=:'sharedchat'),'proposal retains every contributing source permission');
set local role authenticated;
select pg_temp.login('operator');
insert into ai_conversations(organization_id,title,shared,source_permissions)
values(md5('scopes')::uuid,'Shared profile request',true,array['catalog.read']) returning id as personal \gset
set local role service_role;
select ai_propose_action(md5('scopes')::uuid,:'personal',md5('operator')::uuid,'model','settings.update_profile','settings.profile',
  jsonb_build_object('target_user_id',md5('operator')::uuid,'display_name','Own'), '{}',repeat('a',64),gen_random_uuid(),now()+interval '1h',false,'{}',false);
set local role authenticated;
select pg_temp.login('admin');
select is((select count(*) from ai_action_proposals where conversation_id=:'personal'),0::bigint,'self-profile preview stays private even from a peer administrator');
select pg_temp.login('viewer');
select is((select count(*) from ai_action_executions),0::bigint,'execution receipt inherits protected preview scope');
reset role;
select is((select count(*) from ai_action_executions),1::bigint,'retention fixture contains a dispatched proposal');
reset role;
select lives_ok(format('delete from organizations where id=%L',md5('scopes')::uuid),'organization deletion cascades through the AI graph');
select is((select count(*) from ai_messages),0::bigint,'tenant deletion removes messages');
select is((select count(*) from ai_action_proposals),0::bigint,'tenant deletion removes proposals');
select is((select count(*) from organization_audit_log where organization_id=md5('scopes')::uuid),0::bigint,'audit retention ends with tenant deletion');
select is((select count(*) from ai_action_executions),0::bigint,'tenant deletion removes execution receipts');
select * from finish();
rollback;
