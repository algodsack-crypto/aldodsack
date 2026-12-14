create or replace function sync_private.preserve_sync_attempt_generation()
returns trigger language plpgsql security definer set search_path='' as $$
declare latest integer;
begin
  select coalesce(max(attempt),0) into latest from public.sync_job_attempts where job_id=new.id;
  if new.attempt<latest then new.attempt:=latest;end if;
  return new;
end $$;

drop trigger if exists preserve_sync_attempt_generation on public.sync_jobs;
create trigger preserve_sync_attempt_generation before update of attempt on public.sync_jobs
for each row execute function sync_private.preserve_sync_attempt_generation();

update public.sync_jobs job set attempt=history.latest,updated_at=clock_timestamp()
from(select job_id,max(attempt) latest from public.sync_job_attempts group by job_id)history
where job.id=history.job_id and job.attempt<history.latest;

revoke all on function sync_private.preserve_sync_attempt_generation() from public,anon,authenticated,service_role;
