begin;
alter table public.deployments
  add column source_branch text,
  add column source_repo bigint,
  add column redeployed_from integer,
  add column runtime_state text;
alter table public.runner_jobs add column is_preview boolean not null default false;
update public.runner_jobs set retire_at=null where retire_at is not null;
update public.deployments d set source_branch=j.branch, source_repo=j.gitlab_project_id,
  runtime_state=case when j.state='stopped' then 'missing' end
  from public.runner_jobs j where j.deployment_id=d.id;

-- Production and deletion go through the owner-checked server operation.
create function public.protect_version_pointer() returns trigger
language plpgsql set search_path='' as $$
begin
  if current_user in ('authenticated','anon') and
    (new.current_deployment_id is distinct from old.current_deployment_id
      or new.runner_target_id is distinct from old.runner_target_id) then
    raise exception 'Use the deployment management endpoint';
  end if;
  return new;
end $$;
create trigger protect_version_pointer before update on public.projects
for each row execute function public.protect_version_pointer();
create policy managed_deployment_delete on public.deployments as restrictive
  for delete to authenticated using(false);

-- Keep the high water mark after deleting the latest version.
create table public.deployment_counters (
  project_id uuid primary key references public.projects(id) on delete cascade,
  last_version integer not null
);
revoke all on public.deployment_counters from public, anon, authenticated;
alter table public.deployment_counters enable row level security;
insert into public.deployment_counters select project_id,max(version) from public.deployments group by project_id;

create function public.assign_deployment_version() returns trigger
language plpgsql security definer set search_path='' as $$
declare p public.projects;
begin
  select * into strict p from public.projects where id=new.project_id and user_id=new.user_id for update;
  insert into public.deployment_counters as c values(new.project_id,1)
    on conflict(project_id) do update set last_version=c.last_version+1 returning last_version into new.version;
  if new.source='gitlab' and new.redeployed_from is null then
    new.source_branch=p.gitlab_branch;
    new.source_repo=p.gitlab_project_id;
  end if;
  if p.site_type='static' and new.redeployed_from is null then
    update public.projects set runner_target_id=new.id where id=p.id;
  end if;
  return new;
end $$;
create trigger assign_deployment_version before insert on public.deployments
for each row execute function public.assign_deployment_version();

create function public.publish_static_version() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update public.projects set current_deployment_id=new.id,updated_at=now()
    where id=new.project_id and site_type='static' and runner_target_id=new.id;
  return new;
end $$;
create trigger publish_static_version after update of status on public.deployments
for each row when (new.status='ready' and old.status='uploading' and new.redeployed_from is null)
execute function public.publish_static_version();

create table public.deployment_cleanup (
  deployment_id uuid primary key, prefix text not null
);
alter table public.deployment_cleanup enable row level security;
revoke all on public.deployment_cleanup from public,anon,authenticated;
grant select,delete on public.deployment_cleanup to service_role;

create function public.queue_deployment_cleanup() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into public.deployment_cleanup values(old.id,old.user_id::text||'/'||old.project_id::text||'/'||old.id::text||'/');
  return old;
end $$;
create trigger queue_deployment_cleanup after delete on public.deployments
for each row execute function public.queue_deployment_cleanup();

create function public.pending_deployment_files() returns table(id uuid, paths text[])
language sql stable security definer set search_path='' as $$
  select c.deployment_id,array(select o.name from storage.objects o
    where o.bucket_id='prototypes' and o.name like c.prefix||'%' limit 100)
  from public.deployment_cleanup c order by c.deployment_id limit 10
$$;

-- Serialize management actions against publication and the queue.
create function public.manage_deployment(p_user uuid,p_project uuid,p_id uuid,p_action text,p_expected uuid)
returns public.deployments language plpgsql set search_path='' as $$
declare p public.projects; d public.deployments; j public.runner_jobs; created public.deployments;
begin
  select * into strict p from public.projects where id=p_project and user_id=p_user for update;
  select * into strict d from public.deployments where id=p_id and project_id=p.id and user_id=p_user for update;
  if d.status in ('queued','building','uploading') then raise exception '部署进行中'; end if;
  if p_action='delete' then
    if p.current_deployment_id=p_id then raise exception '请先切换生产版本'; end if;
    update public.projects set runner_target_id=null where id=p.id and runner_target_id=p_id;
    delete from public.deployments where id=p_id;
    return d;
  elsif p_action='promote' then
    if p.current_deployment_id is distinct from p_expected or d.status<>'ready'
      or (p.site_type='fullstack' and not exists (
        select 1 from public.runner_jobs where deployment_id=p_id and state='ready' and sandbox_id is not null))
      or (p.site_type='static' and not exists (select 1 from public.deployment_files where deployment_id=p_id))
      then raise exception '版本不可用或生产环境已变更，请刷新'; end if;
    update public.projects set current_deployment_id=p_id,runner_target_id=null,updated_at=now() where id=p.id;
    return d;
  elsif p_action<>'redeploy' or p_action is null then raise exception '无效操作'; end if;
  if exists(select 1 from public.deployments where project_id=p.id and redeployed_from=d.version
     and status in ('queued','building','uploading')) then raise exception '该版本正在重新部署'; end if;
  if p.site_type='fullstack' then
    select * into strict j from public.runner_jobs where deployment_id=p_id;
    if p.runner_binding_id is null or p.gitlab_project_id is distinct from j.gitlab_project_id
      then raise exception '请先绑定原 GitLab 仓库'; end if;
  end if;
  insert into public.deployments(project_id,user_id,version,status,source,commit_sha,commit_message,triggered_by,
    source_repo,source_branch,redeployed_from)
  values(p.id,p_user,1,case when p.site_type='fullstack' then 'queued' else 'uploading' end,
    d.source,d.commit_sha,d.commit_message,d.triggered_by,d.source_repo,d.source_branch,d.version)
  returning * into created;
  if p.site_type='fullstack' then
    insert into public.runner_jobs(deployment_id,project_id,binding_id,gitlab_origin,gitlab_project_id,branch,sha,is_preview)
    values(created.id,p.id,p.runner_binding_id,j.gitlab_origin,j.gitlab_project_id,j.branch,j.sha,true);
  end if;
  return created;
end $$;

create or replace function public.runner_preview_sandbox(p_id uuid) returns text
language sql stable set search_path='' as $$
  select sandbox_id from public.runner_jobs where deployment_id=p_id and state='ready'
$$;

-- Scalar result avoids REST row limits silently dropping retained instances.
create function public.retained_sandboxes() returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',j.deployment_id,'sandbox',j.sandbox_id,
    'state',j.state,'runtime',d.runtime_state)), '[]'::jsonb)
  from public.runner_jobs j join public.deployments d on d.id=j.deployment_id
  where j.state in ('building','ready')
$$;
revoke all on function public.retained_sandboxes() from public,anon,authenticated;
grant execute on function public.retained_sandboxes() to service_role;

create or replace function public.sweep_runner_jobs() returns table(deployment_id uuid)
language sql set search_path='' as $$
  select j.deployment_id from public.runner_jobs j where j.state in ('building','ready')
$$;
create or replace function public.claim_runner_job() returns setof public.runner_jobs
language plpgsql set search_path = '' as $$
declare
  job public.runner_jobs;
begin
  -- Obsolete queued builds and abandoned obsolete builds can be skipped.
  with obsolete as (
    update public.runner_jobs j set state = 'stopped'
    from public.projects p where p.id = j.project_id
      and (j.state = 'queued' or (j.state = 'building' and j.lease_until < now()))
      and ((not j.is_preview and p.runner_target_id is distinct from j.deployment_id) or p.runner_binding_id is distinct from j.binding_id)
    returning j.deployment_id
  )
  update public.deployments d set status = 'stopped' from obsolete o where d.id = o.deployment_id;

  select j.* into job from public.runner_jobs j
    join public.projects p on p.id = j.project_id
    where (j.is_preview or p.runner_target_id = j.deployment_id) and p.runner_binding_id = j.binding_id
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

create or replace function public.finish_runner_job(p_id uuid, p_lease uuid, p_error text) returns boolean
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
      or (not job.is_preview and project.runner_target_id is distinct from p_id) then 'stopped'
    when p_error is not null then 'failed'
    else 'ready'
  end;
  update public.runner_jobs set state = result, lease_id = null, lease_until = null where deployment_id = p_id;
  update public.deployments set status = result, error_message = left(p_error, 500) where id = p_id;
  if result = 'ready' and not job.is_preview then
    update public.projects set current_deployment_id=p_id,updated_at=now() where id=project.id;
  end if;
  return result='ready';
end $$;
drop function public.rollback_runner_deployment(uuid,uuid,uuid);
revoke all on function public.manage_deployment(uuid,uuid,uuid,text,uuid),public.pending_deployment_files()
  from public,anon,authenticated;
grant execute on function public.manage_deployment(uuid,uuid,uuid,text,uuid),public.pending_deployment_files()
  to service_role;
notify pgrst,'reload schema';
commit;
