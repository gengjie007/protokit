-- Run in a transaction on an idle queue, then roll back.
do $$
declare
  u uuid := (select id from auth.users limit 1);
  p uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  v1 uuid;
  v2 uuid;
  v3 uuid;
  j public.runner_jobs;
  blocked boolean := false;
begin
  if exists(select 1 from public.runner_jobs where state in ('queued','building')) then raise exception 'Queue active'; end if;
  insert into public.projects(id,user_id,name,slug,site_type,runner_binding_id,gitlab_project_id,gitlab_branch)
    values(p,u,'Version test',p::text,'fullstack',b,1,'main');
  select deployment_id into v1 from public.enqueue_runner_job(p,b,'https://example.org',repeat('a',40),'A','test');
  select * into j from public.claim_runner_job();
  assert j.deployment_id=v1;
  update public.runner_jobs set sandbox_id='test1' where deployment_id=v1;
  assert public.finish_runner_job(v1,j.lease_id,null);
  select deployment_id into v2 from public.enqueue_runner_job(p,b,'https://example.org',repeat('b',40),'B','test');
  select * into j from public.claim_runner_job();
  update public.runner_jobs set sandbox_id='test2' where deployment_id=v2;
  assert public.finish_runner_job(v2,j.lease_id,null);
  assert public.runner_preview_sandbox(v1)='test1';
  assert not exists(select 1 from public.runner_jobs where project_id=p and retire_at is not null);
  select id into v3 from public.manage_deployment(u,p,v1,'redeploy',v2);
  select * into j from public.claim_runner_job();
  assert j.deployment_id=v3 and j.sha=repeat('a',40) and j.is_preview;
  assert public.finish_runner_job(v3,j.lease_id,null);
  assert (select current_deployment_id=v2 from public.projects where id=p);
  perform public.manage_deployment(u,p,v1,'promote',v2);
  assert (select current_deployment_id=v1 from public.projects where id=p);
  begin
    perform public.manage_deployment(u,p,v1,'delete',v1);
  exception when raise_exception then blocked:=true; end;
  assert blocked;
  perform public.manage_deployment(u,p,v3,'delete',v1);
  assert (select version=4 from public.manage_deployment(u,p,v2,'redeploy',v1));
end $$;

-- A newer publication or manual switch always wins over an older in-flight job.
do $$
declare
  u uuid := (select id from auth.users limit 1);
  p uuid := gen_random_uuid();
  first_id uuid;
  second_id uuid;
  blocked boolean := false;
begin
  insert into public.projects(id,user_id,name,slug) values(p,u,'Static test',p::text);
  insert into public.deployments(project_id,user_id,version,status) values(p,u,1,'uploading') returning id into first_id;
  insert into public.deployments(project_id,user_id,version,status) values(p,u,1,'uploading') returning id into second_id;
  update public.deployments set status='ready' where id=second_id;
  update public.deployments set status='ready' where id=first_id;
  assert (select current_deployment_id=second_id from public.projects where id=p);
  begin
    perform public.manage_deployment(gen_random_uuid(),p,first_id,'delete',second_id);
  exception when no_data_found then blocked:=true; end;
  assert blocked;
  assert not has_function_privilege('authenticated','public.manage_deployment(uuid,uuid,uuid,text,uuid)','EXECUTE');
  assert not has_function_privilege('anon','public.retained_sandboxes()','EXECUTE');
  perform public.manage_deployment(u,p,first_id,'delete',second_id);
  assert exists(select 1 from public.deployment_cleanup where deployment_id=first_id);
  assert not exists(select 1 from public.deployments where id=first_id);
end $$;
