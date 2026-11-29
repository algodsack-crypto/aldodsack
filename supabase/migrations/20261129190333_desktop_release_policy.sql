alter table public.desktop_releases
  add column if not exists mandatory boolean not null default false;

drop function if exists public.promote_desktop_release(text,text,text,text,text);

create function public.promote_desktop_release(
  p_version text,
  p_channel text,
  p_arch text,
  p_signature text,
  p_artifact_path text,
  p_minimum_version text,
  p_mandatory boolean,
  p_notes text default ''
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_version is null or p_version !~ '^[0-9]+\.[0-9]+\.[0-9]+$' then
    raise exception 'Versão inválida';
  end if;
  if p_channel is null or p_channel not in ('stable', 'beta') then
    raise exception 'Canal inválido';
  end if;
  if p_arch is null or p_arch not in ('x86_64', 'aarch64') then
    raise exception 'Arquitetura inválida';
  end if;
  if p_minimum_version is null or p_minimum_version !~ '^[0-9]+\.[0-9]+\.[0-9]+$' then
    raise exception 'Versão mínima inválida';
  end if;
  if string_to_array(p_minimum_version, '.')::integer[] > string_to_array(p_version, '.')::integer[] then
    raise exception 'Versão mínima não pode superar a versão publicada';
  end if;
  if p_mandatory is null then
    raise exception 'Política obrigatória inválida';
  end if;
  if p_signature is null or btrim(p_signature) = '' then
    raise exception 'Assinatura obrigatória';
  end if;
  if p_artifact_path is null or btrim(p_artifact_path) = '' or p_artifact_path ~ '(^|/)\.\.(/|$)' then
    raise exception 'Caminho do artefato inválido';
  end if;
  if p_artifact_path not like p_channel || '/' || p_version || '/%' then
    raise exception 'Caminho do artefato não corresponde ao canal e à versão';
  end if;
  if not exists (
    select 1 from storage.objects
    where bucket_id = 'desktop-releases' and name = p_artifact_path
  ) then
    raise exception 'Artefato não encontrado';
  end if;

  update public.desktop_releases
  set active = false
  where channel = p_channel and target = 'windows' and arch = p_arch and active;

  insert into public.desktop_releases(
    version, channel, target, arch, signature, artifact_path, notes,
    minimum_version, mandatory, active
  ) values (
    p_version, p_channel, 'windows', p_arch, p_signature, p_artifact_path,
    coalesce(p_notes, ''), p_minimum_version, p_mandatory, true
  );
end
$$;

revoke all on function public.promote_desktop_release(text,text,text,text,text,text,boolean,text)
  from public, anon, authenticated;
grant execute on function public.promote_desktop_release(text,text,text,text,text,text,boolean,text)
  to service_role;
