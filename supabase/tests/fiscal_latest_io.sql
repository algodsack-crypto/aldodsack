begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(3);

insert into auth.users(id) values (md5('actor')::uuid);
insert into organizations(id,name) values (md5('one')::uuid,'One'),(md5('two')::uuid,'Two');
with sellers as (
  insert into marketplace_accounts(organization_id,channel,id,name) values
    (md5('one')::uuid,'ML',md5('a')::uuid,'71'),
    (md5('one')::uuid,'ML',md5('b')::uuid,'72'),
    (md5('two')::uuid,'ML',md5('a')::uuid,'73')
  returning organization_id,id,name
)
insert into ml_private.accounts(org,account,seller,actor,cipher)
select organization_id,id,name,md5('actor')::uuid,'fixture' from sellers;

insert into ml_private.snapshots(org,account,kind,id,updated,payload)
select org,account,kind,id,now()-age_days*interval '1 day',jsonb_build_object('status',status)
from ml_private.accounts join (values
  ('71','order',       '101',2,'paid'),
  ('71','fiscal_order','101',1,'cancelled'),
  ('71','shipment',    '101',0,'shipped'),
  ('71','fiscal_order','102',1,'cancelled'),
  ('71','order',       '102',1,'paid'),
  ('71','fiscal_order','103',2,'paid'),
  ('71','order',       '103',1,'cancelled'),
  ('71','listing',     '104',0,'active'),
  ('71','order',       '105',0,'paid'),
  ('72','fiscal_order','101',2,'paid'),
  ('73','order',       '101',2,'paid')
) v(seller,kind,id,age_days,status) using(seller);

select results_eq(
  $$select s.* from (
      select distinct org,account,id from ml_private.snapshots where kind in ('order','fiscal_order')
    ) o left join lateral (
      select f.* from ml_private.fiscal_sales f where (f.org,f.account,f.id)=(o.org,o.account,o.id) limit 1
    ) s on true order by o.org,o.account,o.id$$,
  $$select distinct on (org,account,id) org,account,id,kind,updated,payload
    from ml_private.snapshots where kind in ('order','fiscal_order')
    order by org,account,id,updated desc,(kind='order') desc$$,
  'all rows match legacy latest sales across organizations, accounts and kinds');

select results_eq(
  $$select kind,payload->>'status' from ml_private.fiscal_sales
    where ml_private.fiscal_snapshot_id(org,account,id)=
      ml_private.fiscal_snapshot_id(md5('one')::uuid,md5('a')::uuid,'101')$$,
  $$values ('fiscal_order','cancelled')$$,
  'snapshot ID selects the newer cancellation despite a later shipment');

select results_eq(
  $$select id,kind from ml_private.fiscal_sales
    where org=md5('one')::uuid and payload->>'status'='paid'
      and ml_private.fiscal_snapshot_id(org,account,id)=any(array[
        ml_private.fiscal_snapshot_id(md5('one')::uuid,md5('a')::uuid,'101'),
        ml_private.fiscal_snapshot_id(md5('one')::uuid,md5('a')::uuid,'102'),
        ml_private.fiscal_snapshot_id(md5('one')::uuid,md5('a')::uuid,'103'),
        ml_private.fiscal_snapshot_id(md5('one')::uuid,md5('b')::uuid,'101')
      ]) order by id$$,
  $$values ('101','fiscal_order'),('102','order')$$,
  'paid batch excludes superseded sales and prefers order on ties');

select * from finish();
rollback;
