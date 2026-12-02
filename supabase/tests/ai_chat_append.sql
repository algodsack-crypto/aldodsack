begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(18);
insert into auth.users values(md5('chat writer')::uuid);
insert into organizations values(md5('chat store')::uuid,'Chat');
insert into organization_members(organization_id,user_id,business_role) values
  (md5('chat store')::uuid,md5('chat writer')::uuid,'operator');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('chat writer')::uuid::text,true);
insert into ai_conversations(organization_id,title) values(md5('chat store')::uuid,'Análise');
create function pg_temp.append_msg(previous uuid, sender text, body text) returns uuid
language sql as $$select public.ai_append_message(md5('chat store')::uuid,(select id from ai_conversations),
  previous,sender,body)$$;
select lives_ok($$select pg_temp.append_msg(null,'user','Pergunta')$$,'first device appends its question');
select throws_ok($$select pg_temp.append_msg(null,'user','Pergunta')$$,'40001',null,'retry of a committed insert cannot duplicate it');
select lives_ok($$select pg_temp.append_msg((select id from ai_messages),'device','Resposta')$$,'second device continues at the exact tail');
select throws_ok($$select pg_temp.append_msg((select id from ai_messages where not device_reply),'device','Outra resposta')$$,
  '40001',null,'late completion cannot answer a stale turn');
select throws_ok($$select pg_temp.append_msg((select id from ai_messages where device_reply),'user','Authorization: Bearer fixture')$$,
  '22023',null,'content protection still applies');
select is((select role from ai_messages where device_reply),'user','device transcript never attests provider origin');
select throws_ok($$select pg_temp.append_msg((select id from ai_messages where device_reply),'assistant','Forged')$$,
  '22023',null,'a client cannot mint a trusted assistant turn');
update ai_conversations set archived=true;
select throws_ok($$select pg_temp.append_msg((select id from ai_messages where device_reply),'user','Extra')$$,
  '42501',null,'archiving on another device stops later writes');
select throws_ok($$insert into ai_messages(organization_id,conversation_id,device_reply,content)
  select organization_id,id,true,'fabricated' from ai_conversations$$,
  '42501',null,'direct client insert cannot mark a device reply, even on an archived thread');
select ok(not has_column_privilege('authenticated','ai_messages','device_reply','INSERT'),'marker is RPC only');
update ai_conversations set archived=false;
select throws_ok($$select pg_temp.append_msg((select id from ai_messages order by created_at desc limit 1),'device','duplicate')$$,
  '40001',null,'a device reply must answer the current user question');
select throws_ok($$update ai_conversations set title='sb_secret_abc0123'$$,'22023',null,'credential blocked in title');
select throws_ok($$insert into ai_messages(organization_id,conversation_id,content)
  select organization_id,id,'https://localhost/return?code=fixture' from ai_conversations$$,'22023',null,'OAuth code URL blocked on direct insert');
select throws_ok($$select pg_temp.append_msg((select id from ai_messages order by created_at desc limit 1),'user','URL?x=1&state=abc')$$,
  '22023',null,'OAuth state query blocked via RPC');
select throws_ok($$select pg_temp.append_msg((select id from ai_messages order by created_at desc limit 1),'user','SB_SECRET_abc')$$,
  '22023',null,'Supabase secret blocked via RPC regardless of case');
select id as thread from ai_conversations \gset
reset role;
insert into auth.users values(md5('chat peer')::uuid);
insert into organization_members(organization_id,user_id,business_role) values
  (md5('chat store')::uuid,md5('chat peer')::uuid,'operator');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('chat peer')::uuid::text,true);
select throws_ok(format('select ai_append_message(%L,%L,null,''user'',''hello'')',md5('chat store')::uuid,:'thread'),
  '42501',null,'definer verifies thread ownership for a peer with ai.operate');
reset role;
update ai_conversations set source_permissions=array['fixture.restricted'] where id=:'thread';
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('chat writer')::uuid::text,true);
select throws_ok(format('select ai_append_message(%L,%L,null,''user'',''hello'')',md5('chat store')::uuid,:'thread'),
  '42501',null,'definer verifies the thread source permissions even for its owner');
select ok(not has_function_privilege('anon','public.ai_append_message(uuid,uuid,uuid,text,text)','EXECUTE'),
  'anonymous callers cannot use the definer');
select * from finish();
rollback;
