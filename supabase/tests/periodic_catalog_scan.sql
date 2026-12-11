begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql

select plan(9);
select has_function('public','schedule_marketplace_catalog_scans',array['integer','integer'],
  'periodic catalog scan scheduler exists');

insert into marketplace_accounts(organization_id,channel,id,name,status,capabilities) values
  (md5('inv-org')::uuid,'ML',md5('catalog-connected')::uuid,'ML conectada','connected','["catalog.read"]'),
  (md5('inv-org')::uuid,'ML',md5('catalog-disconnected')::uuid,'ML desconectada','disconnected','["catalog.read"]'),
  (md5('inv-org')::uuid,'Shopee',md5('catalog-shopee')::uuid,'Shopee conectada','connected','["catalog.read"]');

set local role service_role;
select is(schedule_marketplace_catalog_scans(15,10),1::bigint,'first run queues one connected ML catalog');
select is((select count(*) from webhook_inbox
  where event_key::jsonb->>0='catalog' and event_key::jsonb->>1='scheduled'),1::bigint,
  'scheduled scan creates one catalog inbox event');
select is((select account_id from webhook_inbox
  where event_key::jsonb->>0='catalog' and event_key::jsonb->>1='scheduled'),
  md5('catalog-connected')::uuid,'only the connected ML account is queued');
select is((select count(*) from sync_jobs j join webhook_inbox i on i.id=j.event_id
  where i.event_key::jsonb->>0='catalog' and i.event_key::jsonb->>1='scheduled'
    and j.status='queued'),1::bigint,
  'scheduled scan creates a worker job');
select is(schedule_marketplace_catalog_scans(15,10),0::bigint,'same interval does not queue a duplicate');

reset role;
update sync_jobs set status='done' wher event_id in (
  select id from webhook_inbox€Ъ\™H]™[ќЪЩ^NЋљњЫЫ‹OЏЊIШШ][ЩЙИ[™]™[ќЪЩ^NЋљњЫЫ‹OЏЊOIЬШЪY[Y	КNВњЩ]ШШ[›ЫHЩ\ќљXЩWЬ›ЫNВњЩ[XЭ\КШЪY[WЫX\љЩ]XЩWШШ][ЩЧЬШШ[њКMKL
KЋљYЪ[ќ	Ь™XЩ[ќЫЫ\]YШШ[€™\ЬXЭИЫЫЫЭЫ‰КNВњ™\Щ]›ЫNВќ\]HЩXљЫЪЧЪ[›ЮЩ]™XЩZ]™YШ]XЫШЪЧЭ[Y\Э[\

KZ[ќ\ќ[	МM€Z[ќ]\ЙВ€Ъ\™H]™[ќЪЩ^NЋљњЫЫ‹OЏЊIШШ][ЩЙИ[™]™[ќЪЩ^NЋљњЫЫ‹OЏЊOIЬШЪY[Y	ОВњЩ]ШШ[›ЫHЩ\ќљXЩWЬ›ЫNВњЩ[XЭ\КШЪY[WЫX\љЩ]XЩWШШ][ЩЧЬШШ[њКMKL
KNЋљYЪ[ќ	Щ^\™YЫЫЫЭЫ€]Y]Y\ИH™^ШШ[‰КNВ‚њ™\Щ]›ЫNВњЩ]ШШ[›ЫH]][ќXШ]YВњЩ[XЭЩ]ШЫЫ™љYК	Ь™\]Y\ЭљќЭЫZ[KњЭX‰ЛYJ	Ъ[ќ‹]\Щ\‰КNЋќ^ќYJNВњЩ[XЭ›ЭЬЧЫЪК	ЬЩ[XЭШЪY[WЫX\љЩ]XЩWШШ][ЩЧЬШШ[њКMKL
IЛ	НЌLIЛќ[€	Щ\ЪЭЬ\Щ\њИШ[››ЭШЪY[H›ЭљY\€ШШ[њЙКNВ‚њЩ[XЭ
€њ›ЫHљ[љ\Ъ

NВњ›ЫXЪОВ