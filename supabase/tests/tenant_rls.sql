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
with inserted as (
  insert into products (organization_id, name)
  values ('00000000-0000-0000-0000-000000000011', 'Novo')
  returning id
)
select is((select count(id) from inserted), 1::bigint, 'Member can insert products with a generated ID');
with changed as (update products set name = 'Produto C' where id = '00000000-0000-0000-0000-000000000021' returning id)
select is((select count(*) from changed), 1::bigint, 'Member can update products');
select throws_ok($$insert into products (organization_id, name) values ('00000000-0000-0000-0000-000000000012', 'Novo')$$, '42501', null, 'Viewer cannot insert products');
with changed as (update products set name = 'Produto C' where id = '00000000-0000-0000-0000-000000000022' returning id)
select is((select count(*) from changed), 0::bigint, 'Viewer cannot update products');
with changed as (delete from products where id = '00000000-0000-0000-0000-000000000022' returning id)
select is((select count(*) from changed), 0::bigint, 'Viewer cannot delete products');
with changed as (delete from products where organization_id = '00000000-0000-0000-0000-000000000011' and name = 'Novo' returning id)
select is((select count(*) from changed), 1::bigint, 'Member can delete products');
select is((select count(*) from variations), 2::bigint, 'Member and viewer can read variations');
select is(has_column_privilege(current_user, 'public.variations', 'id', 'INSERT'), false,
  'Authenticated clients cannot supply variations.id');
with inserted as (
  insert into variations (organization_id, product_id, sku)
  values ('00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000021', 'SKU-3')
  returning id
)
select is((select count(id) from inserted), 1::bigint, 'Member can insert variations with a generated ID');
with changed as (update variations set sku = 'SKU-2' where id = '00000000-0000-0000-0000-000000000031' returning id)
select is((select count(*) from changed), 1::bigint, 'Member can update variations');
select throws_ok($$insert into variations (organization_id, product_id, sku) values ('00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000022', 'SKU-3')$$, '42501', null, 'Viewer cannot insert variations');
with changed as (update variations set sku = 'SKU-2' where id = '00000000-0000-0000-0000-000000000032' returning id)
select is((select count(*) from changed), 0::bigint, 'Viewer cannot update variations');
with changed as (delete from variations where id = '00000000-0000-0000-0000-000000000032' returning id)
select is((select count(*) from changed), 0::bigint, 'Viewer cannot delete variations');
with changed as (delete from variations where organization_id = '00000000-0000-0000-0000-000000000011' and sku = 'SKU-3' returning id)
select is((select count(*) from changed), 1::bigint, 'Member can delete variations');
select is((select count(*) from warehouses), 2::bigint, 'Member and viewer can read warehouses');
select is(has_column_privilege(current_user, 'public.warehouses', 'id', 'INSERT'), false,
  'Authenticated clients cannot supply warehouses.id');
with inserted as (
  insert into warehouses (organization_id, name)
  values ('00000000-0000-0000-0000-000000000011', 'Novo')
  returning id
)
select is((select count(id) from inserted), 1::bigint, 'Member can insert warehouses with a generated ID');
with changed as (update warehouses set name = 'Depósito C' where id = '00000000-0000-0000-0000-000000000041' returning id)
select is((select count(*) from changed), 1::bigint, 'Member can update warehouses');
select throws_ok($$insert into warehouses (organization_id, name) values ('00000000-0000-0000-0000-000000000012', 'Novo')$$, '42501', null, 'Viewer cannot insert warehouses');
with changed as (update warehouses set name = 'Depósito C' where id = '00000000-0000-0000-0000-000000000042' returning id)
select is((select count(*) from changed), 0::bigint, 'Viewer cannot update warehouses');
with changed as (delete from warehouses where id = '00000000-0000-0000-0000-000000000042' returning id)
select is((select count(*) from changed), 0::bigint, 'Viewer cannot delete warehouses');
with changed as (delete from warehouses where organization_id = '00000000-0000-0000-0000-000000000011' and name = 'Novo' returning id)
select is((select count(*) from changed), 1::bigint, 'Member can delete warehouses');
select throws_ok($$insert into variations (organization_id, product_id, sku) values ('00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000022', 'SKU-X')$$, '23503', null, 'Variation must reference a product in its own organization');
select throws_ok($$insert into variations (organization_id, product_id, sku) values ('00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000021', 'SKU-2')$$, '23505', null, 'SKU is unique within each organization');
select throws_ok($$update products set organization_id = '00000000-0000-0000-0000-000000000012' where id = '00000000-0000-0000-0000-000000000021'$$, '42501', null, 'Client cannot reassign organization');

set local request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000002"}';
select is((select count(*) from organizations), 1::bigint, 'Owner sees only their organization');
select is_empty($$select id from products where organization_id = '00000000-0000-0000-0000-000000000011'$$, 'Owner cannot read products in another organization');
select is_empty($$select id from variations where organization_id = '00000000-0000-0000-0000-000000000011'$$, 'Owner cannot read variations in another organization');
select is_empty($$select id from warehouses where organization_id = '00000000-0000-0000-0000-000000000011'$$, 'Owner cannot read warehouses in another organization');
with changed as (update products set name = 'Intrusão' where organization_id = '00000000-0000-0000-0000-000000000011' returning id)
select is((select count(*) from changed), 0::bigint, 'Owner cannot update products in another organization');
with changed as (delete from warehouses where organization_id = '00000000-0000-0000-0000-000000000011' returning id)
select is((select count(*) from changed), 0::bigint, 'Owner cannot delete warehouses in another organization');
select throws_ok($$insert into products (organization_id, name) values ('00000000-0000-0000-0000-000000000011', 'Intrusão')$$, '42501', null, 'Owner cannot insert products in another organization');
select lives_ok($$insert into warehouses (organization_id, name) values ('00000000-0000-0000-0000-000000000012', 'Depósito secundário')$$, 'Owner can write in their organization');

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
