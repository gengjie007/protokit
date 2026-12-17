-- Run with psql -v ON_ERROR_STOP=1 after applying migrations.
begin;
do $$
declare
 u uuid := (select id from auth.users limit 1);
 p uuid := gen_random_uuid();
 d uuid;
 lease uuid := gen_random_uuid();
 binding uuid := gen_random_uuid();
 payload jsonb;
begin
 assert u is not null;
 perform set_config('request.jwt.claim.sub',u::text,true);
 insert into public.projects(id,user_id,name,slug) values(p,u,'Trace acceptance','trace-'||left(p::text,8));
 insert into public.deployments(project_id,user_id,version,status,file_count,total_size)
 values(p,u,1,'uploading',1,10) returning id into d;
 perform public.zip_publish_stage(d);
 update public.deployments set status='ready' where id=d;
 payload:=public.deployment_detail(d);
 assert payload->'stages'->1->>'state'='success' and jsonb_array_length(payload->'stages')=2,'ZIP';
 assert payload->'deployment'->>'finished_at' is not null;
 perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
 assert public.deployment_detail(d) is null,'wrong user';
 perform set_config('request.jwt.claim.sub',u::text,true);
 update public.projects set site_type='fullstack',gitlab_project_id=123,gitlab_path='test/example',runner_binding_id=binding where id=p;
 insert into public.deployments(project_id,user_id,version,status,source)
 values(p,u,1,'queued','gitlab') returning id into d;
 update public.projects set runner_target_id=d where id=p;
 insert into public.runner_jobs(deployment_id,project_id,binding_id,gitlab_origin,gitlab_project_id,branch,sha,state,lease_id,lease_until)
 values(d,p,binding,'https://example.com',123,'main',repeat('a',40),'building',lease,now()+interval '1 minute');
 update public.deployments set status='building' where id=d;
 begin
   perform public.append_deployment_trace(d,gen_random_uuid(),'[]');
   raise exception 'accepted invalid lease';
 exception when others then
   if sqlerrm <> 'expired lease' then raise; end if;
 end;
 perform public.append_deployment_trace(d,lease,'[{"step":"fetch","level":"stage","message":"fetch"},{"step":"build","level":"stage","message":"build"}]');
 perform public.append_deployment_trace(d,lease,(select jsonb_agg(jsonb_build_object('level','info','step','build','message',repeat('x',1100))) from generate_series(1,1000)));
 perform public.finish_runner_job(d,lease,'test failure');
 payload:=public.deployment_detail(d);
 assert payload->'deployment'->>'repo_path'='test/example','snapshot';
 assert payload->'stages'->4->>'state'='failed' and payload->'stages'->5->>'state'='skipped','failure';
 assert payload->'deployment'->>'logs_truncated'='true' and jsonb_array_length(payload->'logs')=500,'truncation';
 assert (select sum(octet_length(message)+1) from public.deployment_logs where deployment_id=d)<=1048576;
 assert jsonb_array_length(public.deployment_detail(d,(payload->'logs'->499->>'seq')::bigint)->'logs') between 1 and 499;
 delete from public.deployments where id=d;
 assert not exists(select from public.deployment_logs where deployment_id=d);
 assert not exists(select from public.deployment_stages where deployment_id=d);
end $$;
rollback;
