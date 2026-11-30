create or replace function public.create_marketplace_account(org uuid,provider text,account_name text)
returns uuid language plpgsql security definer set search_path='' as $$
declare account uuid;
begin
  if provider not in ('ML','Shopee','MP') or nullif(btrim(account_name),'') is null then
    raise exception 'Conta inválida' using errcode='22023';
  end if;
  if not exists(select 1 from public.organization_members m where m.organization_id=org
    and m.user_id=auth.uid() and m.role in('owner','member')) then
    raise exception 'Permissão insuficiente' using errcode='42501';
  end if;
  insert into public.marketplace_accounts(organization_id,channel,name)
    values(org,provider,btrim(account_name)) returning id into account;
  return account;
end $$;

create function public.delete_marketplace_account(org uuid,provider text,account uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare current_status text;
begin
  if provider not in ('ML','Shopee','MP') then raise exception 'Canal inválido' using errcode='22023';end if;
  if not exists(select 1 from public.organization_members m where m.organization_id=org
    and m.user_id=auth.uid() and m.role='owner') then
    raise exception 'Permissão insuficiente' using errcode='42501';
  end if;
  select a.status into current_status from public.marketplace_accounts a
    where (a.organization_id,a.channel,a.id)=(org,provider,account) for update;
  if current_status is null then return false;end if;
  if current_status='connected' then
    raise exception 'Desconecte a conta antes de excluir' using errcode='55000';
  end if;
  begin
    delete from public.marketplace_accounts a where (a.organization_id,a.channel,a.id)=(org,provider,account);
  exception when foreign_key_violation then
    raise exception 'A conta possui histórico operacional e não pode ser excluída' using errcode='23503';
  end;
  return true;
end $$;

revoke all on function public.create_marketplace_account(uuid,text,text),
  public.delete_marketplace_account(uuid,text,uuid) from public,anon,service_role;
grant execute on function public.create_marketplace_account(uuid,text,text),
  public.delete_marketplace_account(uuid,text,uuid) to authenticated;
