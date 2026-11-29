begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(52);
select has_table('public', 'organizations', 'organizations exists');
select has_table('public', 'profiles', 'profiles exists');
select has_table('public', 'organization_members', 'organization_members exists');
select has_table('public', 'products', 'products exists');
select has_table('public', 'variations', 'variations exists');
select has_table('public', 'warehouses', 'warehouses exists');

insert into auth.users (id) values
  ('00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000002'),
  ('00000000-0000-0000-0000-000000000003');
insert into profiles (id, display_name) values
  ('00000000-0000-0000-0000-000000000001', 'Ana'),
  ('00000000-0000-0000-0000-000000000002', 'Bia');
insert into organizations (id, name) values ('00000000-0000-0000-0000-000000000011', 'Loja A'), ('00000000-0000-0000-0000-000000000012', 'Loja B');
insert into organization_members (organization_id, user_id, role) values
  ('00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000001', 'member'),
  ('00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000001', 'viewer'),
  ('00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000002', 'owner');
insert into products (id, organization_id, name) values
  ('00000000-0000-0000-0000-000000000021', '00000000-0000-0000-0000-000000000011', 'Produto A'), ('00000000-0000-0000-0000-000000000022', '00000000-0000-0000-0000-000000000012', 'Produto B');
insert into variations (id, organization_id, product_id, sku) values
  ('00000000-0000-0000-0000-000000000031', '00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000021', 'SKU-1'), ('00000000-0000-0000-0000-000000000032', '00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000022', 'SKU-1');
insert into warehouses (id, organization_id, name) values
  ('00000000-0000-0000-0000-000000000041', '00000000-0000-0000-0000-000000000011', 'Depósito A'), ('00000000-0000-0000-0000-000000000042', '00000000-0000-0000-0000-000000000012', 'Depósito B');

set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000001","user_metadata":{"role":"owner"}}';
select is((select count(*) from organizations), 2::bigint, 'User can see both organizations they joined');
select is((select count(*) from organization_members), 2::bigint, 'Only own memberships are visible');
select is((select count(*) from profiles), 1::bigint, 'Only own profile is visible');
with changed as (
  update profiles set display_name = 'Ana Maria' where id = (select auth.uid()) returning display_name
)
select is((select display_name from changed), 'Ana Maria', 'User can edit their profile');
select throws_ok($$update organization_members set role = 'owner'$$, '42501', null, 'User cannot promote themselves');

select is((select count(*) from products), 2::bigint, 'Member and viewer can read products');
select is(has_column_privilege(current_user, 'public.products', 'id', 'INSERT'), false,
  'Authenticated clients cannot supply products.id');
select lives_ok($$select save_catalog_item('00000000-0000-0000-0000-000000000011',
  '{"produto":"Novo","sku":"SKU-NOVO"}')$$, 'Member creates products through audited RPC');
select lives_ok($$select save_catalog_item('00000000-0000-0000-0000-000000000011',jsonb_build_object(
  'product_id','00000000-0000-0000-0000-000000000021','variation_id','00000000-0000-0000-0000-000000000031',
  'produto','Produto C','sku','SKU-1'))$$, 'Member updates products through audited RPC');
select throws_ok($$select save_catalog_item('00000000-0000-0000-0000-000000000012','{"produto":"Novo","sku":"SKU-X"}')$$,
  '42501', null, 'Viewer cannot create products through RPC');
select throws_ok($$update products set name='Produto C' where id='00000000-0000-0000-0000-000000000022'$$,
  '42501', null, 'Direct product update is revoked');
select throws_ok($$delete from products where id='00000000-0000-0000-0000-000000000022'$$,
  '42501', null, 'Direct product delete is revoked');
select throws_ok($$delete from products where organization_id='00000000-0000-0000-0000-000000000011'$$,
  '42501', null, 'Members cannot bypass catalog lifecycle');
select is((select count(*) from variations), 3::bigint, 'Member and viewer can read variations');
select is(has_column_privilege(current_user, 'public.variations', 'id', 'INSERT'), false,
  'Authenticated clients cannot supply variations.id');
select lives_ok($$select save_catalog_item('00000000-0000-0000-0000-000000000011',jsonb_build_object(
  'product_id','00000000-0000-0000-0000-000000000021','sku','SKU-3'))$$,
  'Member creates variations through audited RPC');
select lives_ok($$select save_catalog_item('00000000-0000-0000-0000-000000000011',jsonb_build_object(
  'product_id','00000000-0000-0000-0000-000000000021','variation_id',(select id from variations where sku='SKU-3'),
  'sku','SKU-2'))$$, 'Member updates variations through audited RPC');
select throws_ok($$select save_catalog_item('00000000-0000-0000-0000-000000000012',jsonb_build_object(
  'product_id','00000000-0000-0000-0000-000000000022','sku','SKU-3'))$$,
  '42501', null, 'Viewer cannot create variations through RPC');
select throws_ok($$update variations set sku='SKU-X' where id='00000000-0000-0000-0000-000000000032'$$,
  '42501', null, 'Direct variation update is revoked');
select throws_ok($$delete from variations where id='00000000-0000-0000-0000-000000000032'$$,
  '42501', null, 'Direct variation delete is revoked');
select throws_ok($$delete from variations where organization_id='00000000-0000-0000-0000-000000000011'$$,
  '42501', null, 'Members cannot bypass variation lifecycle');
select is((select count(*) from warehouses), 2::bigint, 'Member and viewer can read warehouses');
select is(has_column_privilege(current_user, 'public.warehouses', 'id', 'INSERT'), false,
  'Authenticated clients cannot supply warehouses.id');
select lives_ok($$select create_stock_warehouse('00000000-0000-0000-0000-000000000011','Novo')$$,
  'Member creates warehouses through audited RPC');
select throws_ok($$update warehouses set name='Depósito C' where id='00000000-0000-0000-0000-000000000041'$$,
  '42501', null, 'Direct warehouse update is revoked');
select throws_ok($$select create_stock_warehouse('00000000-0000-0000-0000-000000000012','Novo')$$,
  '42501', null, 'Viewer cannot create warehouses');
select throws_ok($$update warehouses set name='Depósito C' where id='00000000-0000-0000-0000-000000000042'$$,
  '42501', null, 'Viewer cannot update warehouses directly');
select throws_ok($$delete from warehouses where id='00000000-0000-0000-0000-000000000042'$$,
  '42501', null, 'Viewer cannot delete warehouses directly');
select throws_ok($$delete from warehouses where organization_id='00000000-0000-0000-0000-000000000011'$$,
  '42501', null, 'Members cannot bypass warehouse lifecycle');
select throws_ok($$select save_catalog_item('00000000-0000-0000-0000-000000000011',jsonb_build_object(
  'product_id','00000000-0000-0000-0000-000000000022','sku','SKU-X'))$$,
  '22023', null, 'Variation must reference a product in its own organization');
select throws_ok($$select save_catalog_item('00000000-0000-0000-0000-000000000011',jsonb_build_object(
  'product_id','00000000-0000-0000-0000-000000000021','sku','SKU-2'))$$,
  '23505', null, 'SKU is unique within each organization');
select throws_ok($$update products set organization_id = '00000000-0000-0000-0000-000000000012' where id = '00000000-0000-0000-0000-000000000021'$$, '42501', null, 'Client cannot reassign organization');

set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000002"}';
select is((select count(*) from organizations), 1::bigint, 'Owner sees only their organization');
select is_empty($$select id from products where organization_id = '00000000-0000-0000-0000-000000000011'$$, 'Owner cannot read products in another organization');
select is_empty($$select id from variations where organization_id = '00000000-0000-0000-0000-000000000011'$$, 'Owner cannot read variations in another organization');
select is_empty($$select id from warehouses where organization_id = '00000000-0000-0000-0000-000000000011'$$, 'Owner cannot read warehouses in another organization');
select throws_ok($$update products set name='Intrusão' where organization_id='00000000-0000-0000-0000-000000000011'$$,
  '42501', null, 'Owner cannot update products directly');
select throws_ok($$delete from warehouses where organization_id='00000000-0000-0000-0000-000000000011'$$,
  '42501', null, 'Owner cannot delete warehouses directly');
select throws_ok($$insert into products (organization_id, name) values ('00000000-0000-0000-0000-000000000011', 'Intrusão')$$, '42501', null, 'Owner cannot insert products in another organization');
select lives_ok($$select create_stock_warehouse('00000000-0000-0000-0000-000000000012','Depósito secundário')$$,
  'Owner can write through the warehouse RPC');

set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000003","user_metadata":{"role":"owner","organization_id":"00000000-0000-0000-0000-000000000011"}}';
select is_empty($$select id from products$$, 'Editable metadata cannot grant read access');
select throws_ok($$insert into organization_members (organization_id, user_id, role) values ('00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000003', 'owner')$$, '42501', null, 'User cannot create their own membership');
select throws_ok($$insert into products (organization_id, name) values ('00000000-0000-0000-0000-000000000011', 'Intrusão')$$, '42501', null, 'Editable metadata cannot grant write access');

reset role;
delete from organization_members
where organization_id = '00000000-0000-0000-0000-000000000011'
  and user_id = '00000000-0000-0000-0000-000000000001';
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000001"}';
select is_empty($$select id from products where organization_id = '00000000-0000-0000-0000-000000000011'$$, 'Membership removal revokes access immediately');
select is((select count(*) from organizations), 1::bigint, 'Membership removal preserves access to other organizations');

set local role anon;
select throws_ok($$select id from products$$, '42501', null, 'Anonymous API role lacks product privileges');
select * from finish();
rollback;
