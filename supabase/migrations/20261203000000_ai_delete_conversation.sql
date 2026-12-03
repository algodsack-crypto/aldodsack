create function public.ai_delete_conversation(org uuid, conversation uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid();
begin
  perform 1 from public.organization_members member
    where member.organization_id=org and member.user_id=actor and member.business_role<>'viewer'
    for share;
  if not found or public.has_permission('ai','operate',org) is not true then return false; end if;
  delete from public.ai_conversations chat
    where chat.organization_id=org and chat.id=conversation and chat.created_by=actor and not chat.shared;
  return found;
end $$;

revoke all on function public.ai_delete_conversation(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.ai_delete_conversation(uuid,uuid) to authenticated;
