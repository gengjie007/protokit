begin;

alter table public.runner_jobs add column sandbox_id text
  check (sandbox_id is null or sandbox_id ~ '^[a-z0-9-]+$');

create function public.runner_preview_sandbox(p_id uuid) returns text
language sql stable set search_path = '' as $$
  select j.sandbox_id from public.runner_jobs j
    join public.projects p on p.id = j.project_id and p.runner_binding_id = j.binding_id
    where j.deployment_id = p_id and p.current_deployment_id = p_id and j.state = 'ready';
$$;

revoke all on function public.runner_preview_sandbox(uuid) from public, anon, authenticated;
grant execute on function public.runner_preview_sandbox(uuid) to service_role;

commit;
