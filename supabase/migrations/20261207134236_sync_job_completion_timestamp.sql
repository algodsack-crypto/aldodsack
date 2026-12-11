-- Canonical production migration version.
create or replace function public.finish_sync_job(job uuid, generation integer, worker text, outcome text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if outcome is null or outcome not in ('done','failed','retry') then
    raise exception 'Resultado inválido';
  end if;
  update public.sync_jobs
  set status = case when outcome = 'retry' then 'queued' else outcome end,
      worker_id = null,
      available_at = clock_timestamp() + interval '1 second' * power(2,least(attempt,12)),
      updated_at = clock_timestamp()
  where id = job and attempt = generation and worker_id = worker
    and status = 'running' and available_at > clock_timestamp();
  if not found then return false; end if;
  update public.sync_attempts
  set outcome = $4, ended_at = clock_timestamp()
  where job_id = job and attempt = generation;
  insert into public.integration_audit(job_id,action) values(job,outcome);
  return true;
end
$$;

update public.sync_jobs j
set updated_at = completed.ended_at
from (
  select job_id, max(ended_at) as ended_at
  from public.sync_attempts
  where ended_at is not null
  group by job_id
) completed
where j.id = completed.job_id
  and j.updated_at is distinct from completed.ended_at;
