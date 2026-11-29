begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(20);

select has_type('public', 'business_role', 'business role enum exists');
select has_table('public', 'role_permissions', 'permission matrix exists');
select has_table('public', 'organization_invitations', 'invitations exist');
select has_table('public', 'organization_audit_log', 'audit log exists');
select has_function('public', 'has_permission', array['text','text','uuid'], 'permission function exists');

insert into auth.users(id) values
 ('10000000-0000-0000-0000-000000000001'),
 ('10000000-0000-0000-0000-000000000002'),
 ('10000000-0000-0000-0000-000000000003'),
 ('10000000-0000-0000-0000-000000000004');
insert into profiles(id,display_name) values
 ('10000000-0000-0000-0000-000000000001','Admin'),
 ('10000000-0000-0000-0000-000000000002','Gerente'),
 ('10000000-0000-0000-0000-000000000003','Operador'),
 ('10000000-0000-0000-0000-000000000004','Visualizador');
insert into organizations(id,name) values
 ('10000000-0000-0000-0000-000000000011','Loja RBAC'),
 ('10000000-0000-0000-0000-000000000012','Outra loja');
insert into organization_members(organization_id,user_id,role,business_role) values
 ('10000000-0000-0000-0000-000000000011','10000000-0000-0000-0000-000000000001','owner','administrator'),
 ('10000000-0000-0000-0000-000000000011','10000000-0000-0000-0000-000000000002','owner','manager'),
 ('10000000-0000-0000-0000-000000000011','10000000-0000-0000-0000-000000000003','member','operator'),
 ('10000000-0000-0000-0000-000000000011','10000000-0000-0000-0000-000000000004','viewer','viewer');

set local role authenticated;
set local request.jwt.claim.sub='10000000-0000-0000-0000-000000000001';
select ok(has_permission('users','manage','10000000-0000-0000-0000-000000000011'), 'administrator manages users');
select is(get_my_business_role('10000000-0000-0000-0000-000000000011'), 'administrator'::business_role, 'role comes from membership');
select throws_ok($$select get_my_business_role('10000000-0000-0000-0000-000000000012')$$,'42501',null,'guessed organization is denied');

set local request.jwt.claim.sub='10000000-0000-0000-0000-000000000002';
select ok(has_permission('users','manage_operator','10000000-0000-0000-0000-000000000011'), 'manager manages operators');
select is(has_permission('users','manage_administrator','10000000-0000-0000-0000-000000000011'),false,'manager cannot manage administrators');
select throws_ok($$select update_organization_member_role('10000000-0000-0000-0000-000000000011','10000000-0000-0000-0000-000000000001','viewer')$$,'42501',null,'manager cannot demote administrator');

set local request.jwt.claim.sub='10000000-0000-0000-0000-000000000003';
select ok(has_permission('inventory','write','10000000-0000-0000-0000-000000000011'), 'operator writes ordinary inventory');
select is(has_permission('pricing','bulk_write','10000000-0000-0000-0000-000000000011'),false,'operator cannot bulk-price');
select throws_ok($$select invite_organization_member('10000000-0000-0000-0000-000000000011','new@example.com','viewer')$$,'42501',null,'operator cannot invite');

set local request.jwt.claim.sub='10000000-0000-0000-0000-000000000004';
select ok(has_permission('orders','read','10000000-0000-0000-0000-000000000011'), 'viewer reads orders');
select is(has_permission('orders','write','10000000-0000-0000-0000-000000000011'),false,'viewer cannot write orders');

reset role;
insert into auth.users(id) values ('10000000-0000-0000-0000-000000000005');
insert into organization_members(organization_id,user_id,role) values
 ('10000000-0000-0000-0000-000000000012','10000000-0000-0000-0000-000000000005','owner');
select is((select business_role from organization_members where user_id='10000000-0000-0000-0000-000000000005'), 'administrator'::business_role, 'legacy owner is mapped automatically');
update organization_members set role='viewer' where user_id='10000000-0000-0000-0000-000000000005';
select is((select business_role from organization_members where user_id='10000000-0000-0000-0000-000000000005'), 'viewer'::business_role, 'legacy role updates remain compatible');

set local role authenticated;
set local request.jwt.claim.sub='10000000-0000-0000-0000-000000000001';
select throws_ok($$update organization_audit_log set action='tampered'$$,'42501',null,'audit log is immutable');
reset role;
set local request.jwt.claim.sub='';
set local role authenticated;
select throws_ok($$select has_permission('orders','read','10000000-0000-0000-0000-000000000011')$$,'42501',null,'unauthenticated call denied');

select * from finish();
rollback;
