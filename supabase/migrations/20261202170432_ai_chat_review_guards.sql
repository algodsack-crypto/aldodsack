-- The private transcript marker can only be set after the serialized append checks.
revoke insert(device_reply) on public.ai_messages from public,anon,authenticated;
create or replace function public.ai_append_message(org uuid, conversation uuid, previous uuid, sender text, body text)
returns uuid language plpgsql security definer set search_path='' as $$
declare tail uuid; unanswered boolean; actor uuid := auth.uid();
begin
  perform 1 from public.ai_conversations
    where organization_id=org and id=conversation and not archived and not shared and created_by=actor
      and ai_private.has_scope(org,actor,source_permissions) for update;
  if not found or actor is null or public.has_permission('ai','operate',org) is not true then
    raise insufficient_privilege;
  end if;
  select id, role='user' and not device_reply into tail,unanswered from public.ai_messages
    where organization_id=org and conversation_id=conversation order by created_at desc,id desc limit 1;
  if tail is distinct from previous or (sender='device' and unanswered is not true) then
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

create or replace function ai_private.check_content() returns trigger
language plpgsql set search_path='' as $$
declare body text;
begin
  if tg_table_name='ai_messages' then body:=new.content;
  elsif tg_table_name='ai_conversations' then body:=new.title;
  else body:=jsonb_build_array(new.parameters,new.preview)::text;
  end if;
  if body ~* $pattern$"?(?:access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|authorization|password|client[_-]?secret|code[_-]?verifier|private[_-]?key|cookie|secret|token)"?\s*[:=]|bearer\s+[a-z0-9._~-]+|sk-[a-z0-9_-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[a-z0-9_-]+\.eyJ[a-z0-9_-]+\.|sb_secret_[a-z0-9_-]+|[?&](?:code|state)=[^\s&]+$pattern$ then
    raise exception 'Credential material is not allowed in AI history' using errcode='22023';
  end if;
  return new;
end $$;
