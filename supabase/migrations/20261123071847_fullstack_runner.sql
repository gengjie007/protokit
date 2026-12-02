begin;

alter table public.projects
  add column site_type text not null default 'static' check (site_type in ('static', 'fullstack')),
  add column runner_binding_id uuid,
  add column runner_target_id uuid;

create table public.runner_jobs (
  deployment_id uuid primary key references public.deployments(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  binding_id uuid not null,
  gitlab_origin text not null,
  gitlab_project_id bigint not null,
  branch text not null,
  sha text not null check (sha ~ '^[0-9a-f]{40}$'),
  created_at timestamptz not null default now(),
  state text not null default 'queued' check (state in ('queued','building','ready','failed','stopped')),
  lease_id uuid,
  lease_until timestamptz,
  retire_at timestamptz
);
create index runner_jobs_queue on public.runner_jobs(state, created_at);
create index runner_jobs_project on public.runner_jobs(project_id, binding_id);
alter table public.runner_jobs enable row level security;
revoke all on public.runner_jobs from public, anon, authenticated;
grant all on public.runner_jobs to service_role;

-- Existing clients can still create/publish static projects. Runner state is server-owned.
create function public.guard_runner_project() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' and new.source <> 'upload' then
      raise exception 'GitLab bindings are managed by the server';
    end if;
    if tg_op = 'UPDATE' and new.source is distinct from old.source then
      raise exception 'GitLab bindings are managed by the server';
    end if;
    if tg_op = 'UPDATE' and new.site_type is distinct from old.site_type then
      raise exception 'Project type cannot be changed';
    end if;
    if new.site_type = 'fullstack' then
      if tg_op = 'INSERT' then
        if new.current_deployment_id is not null or new.runner_binding_id is not null
          or new.runner_target_id is not null or new.gitlab_project_id is not null
          or new.gitlab_branch is not null or new.gitlab_path is not null
          or new.webhook_secret is not null or new.webhook_id is not null then
          raise exception 'Fullstack projects must bind GitLab through the server';
        end if;
      elsif row(new.current_deployment_id, new.runner_binding_id, new.runner_target_id, new.user_id,
                new.gitlab_project_id, new.gitlab_branch, new.gitlab_path, new.webhook_secret, new.webhook_id, new.source)
        is distinct from
            row(old.current_deployment_id, old.runner_binding_id, old.runner_target_id, old.user_id,
                old.gitlab_project_id, old.gitlab_branch, old.gitlab_path, old.webhook_secret, old.webhook_id, old.source) then
        raise exception 'Fullstack publication is managed by the server';
      end if;
    end if;
  end if;
  return new;
end;
$$;

create trigger guard_runner_project before insert or update on public.projects
for each row execute function public.guard_runner_project();

create policy static_project_deployments_only on public.deployments as restrictive
for insert to authenticated with check (
  exists (select 1 from public.projects p where p.id = project_id and p.site_type = 'static')
);

create policy static_project_deployment_updates_only on public.deployments as restrictive
for update to authenticated using (
  exists (select 1 from public.projects p where p.id = project_id and p.site_type = 'static')
) with check (
  exists (select 1 from public.projects p where p.id = project_id and p.site_type = 'static')
);

create policy static_project_deployment_deletes_only on public.deployments as restrictive
for delete to authenticated using (
  exists (select 1 from public.projects p where p.id = project_id and p.site_type = 'static')
);

create policy static_project_files_only on public.deployment_files as restrictive
for insert to authenticated with check (
  exists (select 1 from public.deployments d join public.projects p on p.id = d.project_id
    where d.id = deployment_id and p.site_type = 'static')
);

create policy static_project_file_updates_only on public.deployment_files as restrictive
for update to authenticated using (
  exists (select 1 from public.deployments d join public.projects p on p.id = d.project_id
    where d.id = deployment_id and p.site_type = 'static')
) with check (
  exists (select 1 from public.deployments d join public.projects p on p.id = d.project_id
    where d.id = deployment_id and p.site_type = 'static')
);

create policy static_project_object_uploads_only on storage.objects as restrictive
for insert to authenticated with check (
  bucket_id <> 'prototypes' or not exists (
    select 1 from public.projects p
    where p.id::text = (storage.foldername(storage.objects.name))[2] and p.site_type = 'fullstack'
  )
);

create policy static_project_object_updates_only on storage.objects as restrictive
for update to authenticated using (
  bucket_id <> 'prototypes' or not exists (
    select 1 from public.projects p
    where p.id::text = (storage.foldername(storage.objects.name))[2] and p.site_type = 'fullstack'
  )
) with check (
  bucket_id <> 'prototypes' or not exists (
    select 1 from public.projects p
    where p.id::text = (storage.foldername(storage.objects.name))[2] and p.site_type = 'fullstack'
  )
);

create function public.enqueue_runner_job(
  p_project uuid, p_binding uuid, p_origin text, p_sha text, p_message text, p_author text
) returns table(deployment_id uuid, version integer, status text)
language plpgsql set search_path = '' as $$
declare
  project public.projects;
  deployment public.deployments;
begin
  select * into project from public.projects where id = p_project for update;
  if not found or project.site_type <> 'fullstack'
      or project.runner_binding_id is distinct from p_binding
      or p_binding is null or project.gitlab_project_id is null or project.gitlab_branch is null then
    raise exception 'GitLab binding changed';
  end if;

  select d.* into deployment from public.deployments d
    join public.runner_jobs j on d.id = j.deployment_id
    where d.id = project.runner_target_id and j.binding_id = p_binding and j.sha = p_sha
      and j.state in ('queued', 'building', 'ready');
  if not found then
    insert into public.deployments(project_id, user_id, version, status, source, commit_sha, commit_message, triggered_by)
    select p_project, project.user_id, coalesce(max(d.version), 0) + 1, 'queued', 'gitlab', p_sha, p_message, p_author
      from public.deployments d where d.project_id = p_project
    returning * into deployment;

    insert into public.runner_jobs(deployment_id, project_id, binding_id, gitlab_origin, gitlab_project_id, branch, sha)
    values (deployment.id, p_project, p_binding, p_origin, project.gitlab_project_id, project.gitlab_branch, p_sha);
    update public.projects set runner_target_id = deployment.id where id = p_project;
  end if;
  return query select deployment.id, deployment.version, deployment.status;
end;
$$;

create function public.claim_runner_job() returns setof public.runner_jobs
language plpgsql set search_path = '' as $$
declare
  job public.runner_jobs;
begin
  -- Obsolete queued builds and abandoned obsolete builds can be skipped.
  with obsolete as (
    update public.runner_jobs j set state = 'stopped'
    from public.projects p where p.id = j.project_id
      and (j.state = 'queued' or (j.state = 'building' and j.lease_until < now()))
      and (p.runner_target_id is distinct from j.deployment_id or p.runner_binding_id is distinct from j.binding_id)
    returning j.deployment_id
  )
  update public.deployments d set status = 'stopped' from obsolete o where d.id = o.deployment_id;

  select j.* into job from public.runner_jobs j
    join public.projects p on p.id = j.project_id
    where p.runner_target_id = j.deployment_id and p.runner_binding_id = j.binding_id
      and (j.state = 'queued' or (j.state = 'building' and j.lease_until < now()))
    order by j.created_at, j.deployment_id limit 1 for update of j skip locked;
  if not found then return; end if;

  update public.runner_jobs j set state = 'building', lease_id = gen_random_uuid(),
    lease_until = now() + interval '1 minute'
    where j.deployment_id = job.deployment_id returning j.* into job;
  update public.deployments set status = 'building' where id = job.deployment_id;
  return next job;
end;
$$;

create function public.finish_runner_job(p_id uuid, p_lease uuid, p_error text) returns boolean
language plpgsql set search_path = '' as $$
declare
  project public.projects;
  job public.runner_jobs;
  result text;
begin
  select p.* into project from public.projects p
    join public.runner_jobs j on j.project_id = p.id where j.deployment_id = p_id for update of p;
  if not found then return false; end if;
  select * into job from public.runner_jobs where deployment_id = p_id for update;
  if job.state <> 'building' or job.lease_id is distinct from p_lease or job.lease_until < now() then
    return false;
  end if;

  result := case
    when project.runner_binding_id is distinct from job.binding_id
      or project.runner_target_id is distinct from p_id then 'stopped'
    when p_error is not null then 'failed'
    else 'ready'
  end;
  update public.runner_jobs set state = result, lease_id = null, lease_until = null where deployment_id = p_id;
  update public.deployments set status = result, error_message = left(p_error, 500) where id = p_id;
  if result = 'ready' then
    update public.runner_jobs set retire_at = case
      when deployment_id = project.current_deployment_id then now() + interval '30 minutes'
      else now()
    end
    where project_id = project.id and state = 'ready' and deployment_id <> p_id;
    update public.projects set current_deployment_id = p_id where id = project.id;
  end if;
  return result = 'ready';
end;
$$;

create function public.sweep_runner_jobs() returns table(deployment_id uuid)
language plpgsql set search_path = '' as $$
begin
  with expired as (
    update public.runner_jobs j set state = 'stopped'
    where j.state = 'ready' and (j.retire_at <= now() or not exists (
      select 1 from public.projects p where p.id = j.project_id and p.runner_binding_id = j.binding_id
    ))
    returning j.deployment_id
  )
  update public.deployments d set status = 'stopped' from expired e where d.id = e.deployment_id;
  return query select j.deployment_id from public.runner_jobs j where j.state in ('building','ready');
end;
$$;

create function public.rollback_runner_deployment(p_project uuid, p_user uuid, p_id uuid) returns boolean
language plpgsql set search_path = '' as $$
declare
  project public.projects;
begin
  select * into project from public.projects
    where id = p_project and user_id = p_user and site_type = 'fullstack' for update;
  if not found then return false; end if;

  update public.runner_jobs set retire_at = null
    where deployment_id = p_id and project_id = p_project and binding_id = project.runner_binding_id
      and state = 'ready' and retire_at > now();
  if not found then return false; end if;

  update public.runner_jobs set retire_at = now() + interval '30 minutes'
    where deployment_id = project.current_deployment_id and state = 'ready';
  update public.projects set current_deployment_id = p_id, runner_target_id = null where id = p_project;
  return true;
end;
$$;

revoke all on function public.enqueue_runner_job(uuid,uuid,text,text,text,text),
  public.claim_runner_job(), public.finish_runner_job(uuid,uuid,text), public.sweep_runner_jobs(),
  public.rollback_runner_deployment(uuid,uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.enqueue_runner_job(uuid,uuid,text,text,text,text),
  public.claim_runner_job(), public.finish_runner_job(uuid,uuid,text), public.sweep_runner_jobs(),
  public.rollback_runner_deployment(uuid,uuid,uuid)
  to service_role;
commit;
