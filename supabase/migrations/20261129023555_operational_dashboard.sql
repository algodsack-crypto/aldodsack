create table public.inventory_alert_settings(
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  minimum_stock integer not null default 0 check(minimum_stock>=0)
);
alter table public.inventory_alert_settings enable row level security;
revoke all on public.inventory_alert_settings from public,anon,authenticated,service_role;
grant select,insert,update on public.inventory_alert_settings to authenticated;
grant select,insert,update,delete on public.inventory_alert_settings to service_role;
create policy organization_read on public.inventory_alert_settings for select to authenticated using(
  organization_id in(select m.organization_id from public.organization_members m));
create policy organization_write on public.inventory_alert_settings for all to authenticated using(
  organization_id in(select m.organization_id from public.organization_members m where m.role in('owner','member')))
  with check(organization_id in(select m.organization_id from public.organization_members m where m.role in('owner','member')));

create view public.operational_dashboard with (security_invoker=true) as
select o.id organization_id,
  (select coalesce(sum(b.available),0) from public.stock_balances b where b.organization_id=o.id)::bigint available,
  (select count(*) from public.variations v where v.organization_id=o.id and
    coalesce((select sum(b.available) from public.stock_balances b where b.organization_id=v.organization_id and b.variation_id=v.id),0)<=0) out_of_stock,
  (select count(*) from public.orders p where p.organization_id=o.id and p.status in ('pending','paid','shipped','return_requested')) open_orders,
  (select count(*) from public.listing_variations lv where lv.organization_id=o.id and not exists (
    select 1 from public.listing_mappings lm where (lm.organization_id,lm.channel,lm.account_id,lm.external_listing_id,lm.external_variation_id)=
      (lv.organization_id,lv.channel,lv.account_id,lv.external_listing_id,lv.external_variation_id)
  )) unmapped
from public.organizations o;

create view public.replenishment_alerts with (security_invoker=true) as
select v.organization_id,'stockout'::text kind,v.id::text entity_key,v.sku label,
  'Mínimo: '||coalesce(s.minimum_stock,0)||'; '||coalesce(string_agg(distinct w.name,', ' order by w.name),'Sem depósito') detail
from public.variations v
left join public.stock_balances b on (b.organization_id,b.variation_id)=(v.organization_id,v.id)
left join public.warehouses w on (w.organization_id,w.id)=(b.organization_id,b.warehouse_id)
left join public.inventory_alert_settings s on s.organization_id=v.organization_id
group by v.organization_id,v.id,v.sku,s.minimum_stock
having coalesce(sum(b.available),0)<=coalesce(s.minimum_stock,0)
union all
select lv.organization_id,'unmapped',concat_ws(':',lv.channel,lv.account_id,lv.external_listing_id,lv.external_variation_id),l.title,
  case lv.channel when 'ML' then 'Mercado Livre' else lv.channel end
from public.listing_variations lv
join public.listings l using(organization_id,channel,account_id,external_listing_id)
where not exists (select 1 from public.listing_mappings lm where
  (lm.organization_id,lm.channel,lm.account_id,lm.external_listing_id,lm.external_variation_id)=
  (lv.organization_id,lv.channel,lv.account_id,lv.external_listing_id,lv.external_variation_id));

revoke all on public.operational_dashboard,public.replenishment_alerts from public,anon,authenticated,service_role;
grant select on public.operational_dashboard,public.replenishment_alerts to authenticated;
