begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(14);

select has_column('public', 'desktop_releases', 'mandatory', 'release stores mandatory policy');
select has_function('public', 'promote_desktop_release',
  array['text','text','text','text','text','text','boolean','text'],
  'publisher accepts channel and compatibility policy');

insert into storage.objects(bucket_id, name) values
  ('desktop-releases', 'stable/0.2.0/app.nsis.zip'),
  ('desktop-releases', 'beta/0.3.0/app.nsis.zip');

select lives_ok($$select public.promote_desktop_release(
  '0.2.0','stable','x86_64','signed-stable','stable/0.2.0/app.nsis.zip','0.1.0',false,'Estável'
)$$, 'stable release is promoted with policy');
select is((select channel from desktop_releases where version='0.2.0'), 'stable', 'stable channel is stored');
select is((select minimum_version from desktop_releases where version='0.2.0'), '0.1.0', 'minimum version is stored');
select is((select mandatory from desktop_releases where version='0.2.0'), false, 'optional policy is stored');
select is((select signature from desktop_releases where version='0.2.0'), 'signed-stable', 'signed artifact signature is unchanged');

select lives_ok($$select public.promote_desktop_release(
  '0.3.0','beta','x86_64','signed-beta','beta/0.3.0/app.nsis.zip','0.2.0',true,'Beta'
)$$, 'beta release is promoted with mandatory policy');
select is((select mandatory from desktop_releases where version='0.3.0' and channel='beta'), true, 'mandatory policy is stored');
select is((select count(*) from desktop_releases where active), 2::bigint, 'stable and beta channels remain independently active');

select throws_ok($$select public.promote_desktop_release(
  '0.4.0','nightly','x86_64','signed','beta/0.3.0/app.nsis.zip','0.1.0',false,''
)$$, 'P0001', null, 'unknown channel is rejected');
select throws_ok($$select public.promote_desktop_release(
  '0.4.0','stable','x86_64','signed','stable/0.2.0/app.nsis.zip','invalid',false,''
)$$, 'P0001', null, 'malformed minimum version is rejected');
select throws_ok($$select public.promote_desktop_release(
  '0.4.0','stable','x86_64','signed','stable/0.2.0/app.nsis.zip','0.5.0',true,''
)$$, 'P0001', null, 'minimum version above release is rejected');
select throws_ok($$select public.promote_desktop_release(
  '0.3.0','stable','x86_64','signed','beta/0.3.0/app.nsis.zip','0.1.0',false,''
)$$, 'P0001', null, 'artifact path must match channel and version');

select * from finish();
rollback;
