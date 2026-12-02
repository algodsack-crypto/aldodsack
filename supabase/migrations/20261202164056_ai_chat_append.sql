-- The desktop is a user client. Its private transcript has user provenance.
-- Only the Task 2 trusted adapter may insert an attested assistant message.
alter table public.ai_messages add column device_reply boolean not null default false;
grant insert(device_reply) on public.ai_messages to authenticated;
create policy private_device_transcript on public.ai_messages as restrictive for insert to authenticated
with check (not device_reply or (role='user' and exists (select from public.ai_conversations c
  where c.id=conversation_id and c.organization_id=ai_messages.organization_id and not c.shared)));

-- Serialize desktop turns against the conversation the user actually viewed.
create function public.ai_append_message(org uuid, conversation uuid, previous uuid, sender text, body text)
returns uuid language plpgsql security invoker set search_path='' as $$
declare tail uuid;
begin
  perform 1 from public.ai_conversations
    where organization_id=org and id=conversation and not archived and not shared and created_by=(select auth.uid()) for update;
  if not found or not public.has_permission('ai','operate',org) then
    raise insufficient_privilege;
  end if;
  select id into tail from public.ai_messages
    where organization_id=org and conversation_id=conversation order by created_at desc,id desc limit 1;
  if tail is distinct from previous then
    raise serialization_failure;
  end if;
  if sender is null or sender not in ('user','device') then
    raise invalid_parameter_value;
  end if;
  insert into public.ai_messages(organization_id,conversation_id,device_reply,content)
    values(org,conversation,sender='device',body) returning id into tail;
  return tail;
end $$;
revoke all on function public.ai_append_message(uuid,uuid,uuid,text,text) from public,anon,service_role;
grant execute on function public.ai_append_message(uuid,uuid,uuid,text,text) to authenticated;
