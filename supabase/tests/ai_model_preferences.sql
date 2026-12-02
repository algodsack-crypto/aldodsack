begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(12);

insert into organizations values (md5('ai prefs A')::uuid,'Loja A'),(md5('ai prefs B')::uuid,'Loja B');
insert into auth.users(id) select md5(name)::uuid from unnest(array['ai prefs editor','ai prefs peer']) name;
insert into organization_members(organization_id,user_id,business_role) values
  (md5('ai prefs A')::uuid,md5('ai prefs editor')::uuid,'operator'),
  (md5('ai prefs B')::uuid,md5('ai prefs editor')::uuid,'operator'),
  (md5('ai prefs A')::uuid,md5('ai prefs peer')::uuid,'administrator');

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('ai prefs editor')::uuid::text,true);
select ok(has_permission('ai','read',md5('ai prefs A')::uuid),'operator may read AI');
select ok(has_permission('ai','operate',md5('ai prefs A')::uuid),'operator may operate AI');
select lives_ok($$
  insert into ai_model_preferences values
    (md5('ai prefs A')::uuid,md5('ai prefs editor')::uuid,'model-a'),
    (md5('ai prefs B')::uuid,md5('ai prefs editor')::uuid,'model-b')
$$,'same user has independent preferences per organization');
select lives_ok($$
  insert into ai_model_preferences values (md5('ai prefs A')::uuid,md5('ai prefs editor')::uuid,'model-c')
  on conflict (organization_id,user_id) do update
  set organization_id=excluded.organization_id,user_id=excluded.user_id,preferred_model=excluded.preferred_model
$$,'authorized user may upsert own preference through PostgREST');
select is((select preferred_model from ai_model_preferences where organization_id=md5('ai prefs B')::uuid),
  'model-b','upsert preserves the other organization');

select set_config('request.jwt.claim.sub',md5('ai prefs peer')::uuid::text,true);
select is((select count(*) from ai_model_preferences),0::bigint,'even an administrator cannot enumerate other users’ preferences');
select throws_ok($$
  insert into ai_model_preferences values (md5('ai prefs A')::uuid,md5('ai prefs editor')::uuid,'model-d')
  on conflict (organization_id,user_id) do update set preferred_model=excluded.preferred_model
$$,'42501',null,'administrator cannot write another user’s preference');
select throws_ok($$
  insert into ai_model_preferences values (md5('ai prefs B')::uuid,md5('ai prefs peer')::uuid,'model-a')
$$,'42501',null,'nonmember cannot create a preference in another organization');

reset role;
update organization_members set business_role='viewer'
where organization_id=md5('ai prefs A')::uuid and user_id=md5('ai prefs editor')::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('ai prefs editor')::uuid::text,true);
select ok(has_permission('ai','read',md5('ai prefs A')::uuid),'viewer may read AI');
select ok(not has_permission('ai','operate',md5('ai prefs A')::uuid),'viewer may only read AI');
select throws_ok($$
  insert into ai_model_preferences values (md5('ai prefs A')::uuid,md5('ai prefs editor')::uuid,'model-d')
  on conflict (organization_id,user_id) do update set preferred_model=excluded.preferred_model
$$,'42501',null,'demoted user cannot upsert own preference');
select is((select preferred_model from ai_model_preferences where organization_id=md5('ai prefs A')::uuid),
  'model-c','viewer still reads the previously saved preference');

select * from finish();
rollback;
