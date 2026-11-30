create table public.desktop_releases (
  version text not null check (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  channel text not null default 'stable' check (channel in ('stable','beta')),
  target text not null default 'windows',
  arch text not null check (arch in ('x86_64','aarch64')),
  signature text not null,
  artifact_path text not null unique check (artifact_path !~ '(^|/)\.\.(/|$)'),
  notes text not null default '',
  published_at timestamptz not null default now(),
  minimum_version text check (minimum_version is null or minimum_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  active boolean not null default false,
  primary key(channel,target,arch,version)
);
create unique index desktop_releases_one_active on public.desktop_releases(channel,target,arch) where active;
alter table public.desktop_releases enable row level security;
revoke all on public.desktop_releases from anon, authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('desktop-releases','desktop-releases',false,268435456,array['application/octet-stream'])
on conflict(id) do update set public=false;

create function public.promote_desktop_release(
  p_version text, p_arch text, p_signature text, p_artifact_path text, p_notes text default ''
) returns void language plpgsql security definer set search_path='' as $$
begin
  if not exists (
    select 1 from storage.objects where bucket_id='desktop-releases' and name=p_artifact_path
  ) then raise exception 'Artefato não encontrado'; end if;
  update public.desktop_releases set active=false
    where channel='stable' and target='windows' and arch=p_arch and active;
  insert into public.desktop_releases(version,channel,target,arch,signature,artifact_path,notes,active)
  values(p_version,'stable','windows',p_arch,p_signature,p_artifact_path,p_notes,true);
end $$;
revoke all on function public.promote_desktop_release(text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.promote_desktop_release(text,text,text,text,text) to service_role;
