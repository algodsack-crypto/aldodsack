-- Each routine reads only the seller and resources it needs. Never return tokens or provider payloads.
create function ml_private.full_summary(o uuid,a uuid,section text) returns jsonb
language sql stable set search_path='' as $$
 with target as (
   select * from ml_private.accounts where org=o and account=a
 ), pool as (
   select i.*,s.stock,s.observed,s.positive_since,s.plan,m.variation_id,v.sku,v.ean barcode,v.cost_minor,
     b.available,b.average_cost_minor,lv.external_sku,lv.barcode external_barcode
   from ml_private.full_items i join target t using(org,account)
   left join ml_private.full_stock s using(org,account,inventory)
   left join public.listing_variations lv on
    (lv.organization_id,lv.channel,lv.account_id,lv.external_listing_id,lv.external_variation_id)=(o,'ML',a,i.mlb,i.variant)
   left join public.listing_mappings m on
    (m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id)=(o,'ML',a,i.mlb,i.variant)
   left join public.variations v on (v.organization_id,v.id)=(o,m.variation_id)
   left join public.stock_balances b on (b.organization_id,b.warehouse_id,b.variation_id)=(o,t.warehouse,m.variation_id)
 ), items as (
   select jsonb_agg(jsonb_build_object(
     'id',mlb||':'||variant,'mlb',mlb,'variant',variant,'inventory',inventory,
     'title',coalesce(meta->>'title',mlb),'variation',coalesce(meta->>'variation',''),'photo',meta->>'photo',
     'sku',coalesce(sku,nullif(external_sku,''),meta->>'sku',''),'barcode',coalesce(nullif(barcode,''),external_barcode),
     'cost',coalesce(nullif(average_cost_minor,0),nullif(cost_minor,0)),'local',case when variation_id is not null then coalesce(available,0) end,'mapped',variation_id,
     'total',stock->'total','unavailable',stock->'unavailable','available',stock->'available',
     'details',coalesce(stock->'details','{}'),'observed',observed,'positiveSince',positive_since,'restricted',restricted,
     'suggested',plan->'suggested','urgency',plan->'urgency','history',coalesce(plan->'history','[]'))
     order by inventory nulls last,mlb,variant) rows from pool where section<>'settings'
 ), sales as (
    select jsonb_agg(l||jsonb_build_object('order',s.id,'day',s.day,'full',s.is_full) order by s.day desc,s.id) rows
    from ml_private.full_orders s cross join lateral jsonb_array_elements(s.lines) l
    where (s.org,s.account)=(o,a) and s.day>=(now() at time zone 'America/Sao_Paulo')::date-89 and s.is_full is not null
      and (s.is_full or section in ('eligible','costs','ai','daily'))
      and section in ('overview','stock','replenish','new','sales','costs','eligible','withdrawals','ai','daily')
 ), moves as (
    select jsonb_agg(info order by occurred desc) rows from (
     select info,occurred from ml_private.full_operations
     where (org,account)=(o,a) and section in ('overview','history','issues','shipments','withdrawals','daily')
     order by occurred desc limit 2000) r
 ), records as (
    select jsonb_agg(info||jsonb_build_object('at',changed) order by changed desc) rows
    from ml_private.full_records where (org,account)=(o,a) and section in
      ('overview','issues','withdrawals','costs','eligible','ai','daily')
 )
 select jsonb_build_object('now',now(),'last',c.successful,'pending',coalesce(c.queued>now()-interval '3 minutes' and c.finished is null,false),
   'paused',coalesce(c.paused,false),'errors',case when c.queued<=now()-interval '3 minutes' and c.finished is null
     then '["timeout"]'::jsonb else coalesce(c.errors,'[]') end,
   'settings',coalesce(c.settings,'{"days":30,"period":30,"lead":0,"safety":0,"idle":30,"aging":60}'),
   'alerts',coalesce(c.alerts,'[]'),'since',c.cursor_state->>'historyFrom',
   'unknown',(select count(*) from ml_private.full_orders f where (f.org,f.account)=(o,a) and is_full is null and lines<>'[]'),
   'discovered',(select count(*) from public.listings l where (l.organization_id,l.channel,l.account_id)=(o,'ML',a)),
   'scanned',(select count(distinct mlb) from ml_private.full_items where org=o and account=a),
   'items',coalesce(items.rows,'[]'),'sales',coalesce(sales.rows,'[]'),
   'movements',coalesce(moves.rows,'[]'),'tickets',coalesce(records.rows,'[]'))
 from target left join ml_private.full_control c using(org,account)
 cross join items cross join sales cross join moves cross join records
$$;
revoke all on function ml_private.full_summary(uuid,uuid,text) from public,anon,authenticated,service_role;
create function public.full_data(org_id uuid,account_id uuid,section text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare shipments jsonb:='[]';
begin
 if not ml_private.full_access(org_id,account_id) then raise exception 'Acesso negado' using errcode='42501';end if;
 if section not in ('settings','history','sales','eligible','costs') then
   shipments:=public.full_shipments(org_id,account_id);
 end if;
 return ml_private.full_summary(org_id,account_id,section)||jsonb_build_object('shipments',shipments);
end $$;
revoke all on function public.full_data(uuid,uuid,text) from public,anon,service_role;
grant execute on function public.full_data(uuid,uuid,text) to authenticated;
