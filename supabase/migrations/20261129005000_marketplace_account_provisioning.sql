create function public.create_marketplace_account(org uuid, provider text, account_name text)
returns uuid language plpgsql security definer set search_path='' as $$
declare account uuid;
begin
  if provider not in ('ML','Shopee') or nullif(btrim(account_name),'') is null then
    raise exception 'Conta inválida' using errcode='22023';
  end if;
  if not exists (
    select 1 from public.organization_members m
    where m.organization_id=org and m.user_id=auth.uid() and m.role in ('owner','member')
  ) then raise exception 'Permissão insuficiente' using errcode='42501'; end if;
  insert into public.marketplace_accounts(organization_id,channel,name)
  values(org,provider,btrim(account_name)) returning id into account;
  return account;
end $$;
revoke all on function public.create_marketplace_account(uuid,text,text) from public,anon,service_role;
grant execute on function public.create_marketplace_account(uuid,text,text) to authenticated;
