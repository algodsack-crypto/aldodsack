begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(12);

insert into organizations values
  (md5('delete org')::uuid,'Delete AI'),
  (md5('other delete org')::uuid,'Other Delete AI');
insert into auth.users(id) select md5(name)::uuid
from unnest(array['delete owner','delete peer','delete viewer','other delete owner']) name;
insert into organization_members(organization_id,user_id,business_role) values
  (md5('delete org')::uuid,md5('delete owner')::uuid,'operator'),
  (md5('delete org')::uuid,md5('delete peer')::uuid,'operator'),
  (md5('delete org')::uuid,md5('delete viewer')::uuid,'viewer'),
  (md5('other delete org')::uuid,md5('other delete owner')::uuid,'operator');

insert into ai_conversations(id,organization_id,created_by,title,source_permissions) values
  (md5('delete target')::uuid,md5('delete org')::uuid,md5('delete owner')::uuid,'Delete target','{}'),
  (md5('cross tenant target')::uuid,md5('delete org')::uuid,md5('delete owner')::uuid,'Cross tenant target','{}'),
  (md5('viewer target')::uuid,md5('delete org')::uuid,md5('delete owner')::uuid,'Viewer target','{}');
insert into ai_conversations(id,organization_id,created_by,title,source_permissions,shared) values
  (md5('shared target')::uuid,md5('delete org')::uuid,md5('delete owner')::uuid,'Shared target','{}',true);
insert into ai_messages(id,organization_id,conversation_id,created_by,content) values
  (md5('delete message')::uuid,md5('delete org')::uuid,md5('delete target')::uuid,md5('delete owner')::uuid,'Delete me');
insert into ai_action_proposals(id,organization_id,conversation_id,actor_id,model,tool,required_permission,
  parameters,preview,source_hash,proposal_hash,idempotency_key,reinforced,expires_at,status,confirmed_at)
values(md5('delete proposal')::uuid,md5('delete org')::uuid,md5('delete target')::uuid,
  md5('delete owner')::uuid,'model','inventory.adjust','inventory.write','{}','{}',repeat('a',64),repeat('b',64),
  md5('delete operation')::uuid,false,now()+interval '1 hour','running',now());
insert into ai_action_executions(proposal_id,organization_id)
values(md5('delete proposal')::uuid,md5('delete org')::uuid);

select has_function('public','ai_delete_conversation',array['uuid','uuid'],
  'tenant-scoped permanent deletion RPC exists');

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('other delete owner')::uuid::text,true);
select is(ai_delete_conversation(md5('delete org')::uuid,md5('cross tenant target')::uuid),false,
  'cross-tenant caller is denied');
reset role;
select ok(exists(select from ai_conversations where id=md5('cross tenant target')::uuid),
  'cross-tenant denial preserves the conversation');

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('delete owner')::uuid::text,true);
select is(ai_delete_conversation(md5('delete org')::uuid,md5('shared target')::uuid),false,
  'shared conversation cannot be deleted');
reset role;
select ok(exists(select from ai_conversations where id=md5('shared target')::uuid),
  'shared-conversation denial preserves the conversation');

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('delete viewer')::uuid::text,true);
select is(ai_delete_conversation(md5('delete org')::uuid,md5('viewer target')::uuid),false,
  'viewer is denied permanent deletion');
reset role;
select ok(exists(select from ai_conversations where id=md5('viewer target')::uuid),
  'viewer denial preserves the conversation');

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('delete owner')::uuid::text,true);
select is(ai_delete_conversation(md5('delete org')::uuid,md5('missing delete target')::uuid),false,
  'stale or nonexistent ID is a safe no-op');
select is(ai_delete_conversation(md5('delete org')::uuid,md5('delete target')::uuid),true,
  'owner can permanently delete a private conversation');
reset role;
select is((select count(*) from ai_messages where conversation_id=md5('delete target')::uuid),0::bigint,
  'conversation deletion cascades to messages');
select is((select count(*) from ai_action_proposals where conversation_id=md5('delete target')::uuid),0::bigint,
  'conversation deletion cascades to proposals');
select is((select count(*) from ai_action_executions where proposal_id=md5('delete proposal')::uuid),0::bigint,
  'conversation deletion cascades to execution receipts');

select * from finish();
rollback;
