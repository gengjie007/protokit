begin;
alter table public.deployments add column started_at timestamptz, add column finished_at timestamptz,
  add column repo_path text, add column logs_truncated boolean not null default false;

create table public.deployment_stages (
  deployment_id uuid references public.deployments on delete cascade,
  step text not null, position int not null, state text not null default 'waiting',
  started_at timestamptz, finished_at timestamptz, summary text,
  primary key(deployment_id,step)
);
create table public.deployment_logs (
  deployment_id uuid references public.deployments on delete cascade,
  seq bigint generated always as identity, step text not null, at timestamptz default clock_timestamp(),
  level text not null, message text not null, primary key(deployment_id,seq)
);
alter table public.deployment_stages enable row level security;
alter table public.deployment_logs enable row level security;
revoke all on public.deployment_stages,public.deployment_logs from public,anon,authenticated;

-- Only expose logs through the owner-scoped reader. Never return a worker lease.
create function public.deployment_detail(p_id uuid,p_after bigint default 0) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('deployment',to_jsonb(d),'stages',coalesce((
    select jsonb_agg(s order by position) from public.deployment_stages s where deployment_id=d.id
  ),'[]'),'first', (select min(seq) from public.deployment_logs where deployment_id=d.id),
  'logs',coalesce((select jsonb_agg(l order by seq) from (
    select seq,step,at,level,message from public.deployment_logs
    where deployment_id=d.id and seq>p_after order by seq limit 500
  ) l),'[]'))
  from public.deployments d join public.projects p on p.id=d.project_id
  where d.id=p_id and d.user_id=auth.uid() and p.user_id=auth.uid()
$$;

create function public.trim_deployment_logs(did uuid) returns void
language plpgsql set search_path='' as $$
begin
  delete from public.deployment_logs where deployment_id=did and seq <= (
    select max(seq) from (
      select seq,sum(octet_length(message)+1) over(order by seq desc) bytes,
        row_number() over(order by seq desc) n
      from public.deployment_logs where deployment_id=did
    ) recent where bytes>1048576 or n>10000
  );
  if found then update public.deployments set logs_truncated=true where id=did; end if;
end $$;

create function public.trace_version() returns trigger language plpgsql security definer set search_path='' as $$
declare
  steps text[];
  t timestamptz := clock_timestamp();
  active text;
begin
  if tg_when='BEFORE' then
    if tg_op='INSERT' then
      if new.source='gitlab' then
        select gitlab_path into new.repo_path from public.projects where id=new.project_id
          and user_id=new.user_id and gitlab_project_id=new.source_repo;
        if new.redeployed_from is not null then
          new.repo_path := coalesce((select repo_path from public.deployments where project_id=new.project_id
            and version=new.redeployed_from and user_id=new.user_id),new.repo_path);
        end if;
      end if;
      new.started_at := t;
      new.finished_at := null;
    elsif new.status in ('ready','failed','stopped') and old.status in ('queued','building','uploading') then
      new.finished_at := t;
    end if;
    return new;
  end if;
  if tg_op='INSERT' or new.status='building' then
    if new.status='building' then
      if old.status='building' then update public.deployments set logs_truncated=false where id=new.id; end if;
      delete from public.deployment_logs where deployment_id=new.id;
      delete from public.deployment_stages where deployment_id=new.id;
    end if;
    steps := case
      when new.status in ('queued','building') then array['init','fetch','sandbox','install','build','start','probe','publish']
      when new.source='gitlab' or new.redeployed_from is not null then array['files','upload','publish']
      else array['upload','publish'] end;
    insert into public.deployment_stages(deployment_id,step,position)
      select new.id,k,i from unnest(steps) with ordinality as a(k,i);
    if new.status='queued' then return new; end if;
    active := steps[1];
    update public.deployment_stages set state='running',started_at=t where deployment_id=new.id and step=active;
    insert into public.deployment_logs(deployment_id,step,level,message)
      values(new.id,active,'info',case when active='upload' then '收到已解压文件，开始上传，共 '||new.file_count||' 个文件'
        when active='files' then '获取并校验静态文件' else '开始部署 v'||new.version end);
  elsif old.status in ('queued','building','uploading') and new.status in ('ready','failed','stopped') then
    update public.deployment_stages set state=case new.status when 'ready' then 'success' else new.status end,
      finished_at=t, summary=case when new.status='failed' then new.error_message end
      where deployment_id=new.id and state='running' returning step into active;
    update public.deployment_stages set state='skipped' where deployment_id=new.id and state='waiting';
    insert into public.deployment_logs(deployment_id,step,level,message)
      values(new.id,coalesce(active,'init'),case new.status when 'ready' then 'success' when 'failed' then 'error' else 'warn' end,
      case new.status when 'ready' then '部署成功' when 'failed' then '部署失败，请查看错误摘要' else '部署已停止' end);
    perform public.trim_deployment_logs(new.id);
  end if;
  return new;
exception when others then
  raise warning 'deployment trace unavailable: %',sqlstate;
  return new;
end $$;
create trigger trace_snapshot before insert or update of status on public.deployments for each row execute function public.trace_version();
create trigger trace_progress after insert or update of status on public.deployments for each row execute function public.trace_version();

create function public.append_deployment_trace(p_id uuid,p_lease uuid,p_events jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare
  e jsonb;
  t timestamptz;
  k text;
  pos int;
begin
  if p_lease is not null then
    perform 1 from public.runner_jobs where deployment_id=p_id and lease_id=p_lease
      and state='building' and lease_until>clock_timestamp() for update;
    if not found then raise exception 'expired lease'; end if;
  end if;
  perform 1 from public.deployments where id=p_id and status=case when p_lease is null then 'uploading' else 'building' end for update;
  if not found then return; end if;
  for e in select value from jsonb_array_elements(p_events) loop
    k := e->>'step';
    t := coalesce((e->>'at')::timestamptz,clock_timestamp());
    if e->>'level'='stage' then
      -- A process that exits during the first checks is a startup failure.
      if k='start' and exists(select from public.deployment_stages where deployment_id=p_id and step='probe' and state='running') then
        update public.deployment_stages set state='stopped',finished_at=t where deployment_id=p_id and step='probe';
        update public.deployment_stages set state='running',finished_at=null where deployment_id=p_id and step='start';
      end if;
      select position into pos from public.deployment_stages where deployment_id=p_id and step=k and state='waiting';
      if not found then continue; end if;
      update public.deployment_stages set state='success',finished_at=t where deployment_id=p_id and state='running';
      update public.deployment_stages set state='skipped' where deployment_id=p_id and position<pos and state='waiting';
      update public.deployment_stages set state='running',started_at=t where deployment_id=p_id and step=k;
    end if;
    insert into public.deployment_logs(deployment_id,step,at,level,message)
      values(p_id,k,t,e->>'level',left(e->>'message',8192));
  end loop;
  perform public.trim_deployment_logs(p_id);
end $$;

create function public.zip_publish_stage(p_id uuid) returns void language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from public.deployments where id=p_id and user_id=auth.uid() and source='upload' and status='uploading') then
    perform public.append_deployment_trace(p_id,null,'[{"step":"publish","level":"stage","message":"上传完成，写入文件清单并发布"}]');
  end if;
end $$;
revoke all on function public.trim_deployment_logs(uuid),public.trace_version(),public.append_deployment_trace(uuid,uuid,jsonb),
  public.zip_publish_stage(uuid),public.deployment_detail(uuid,bigint) from public,anon,authenticated;
grant execute on function public.append_deployment_trace(uuid,uuid,jsonb) to service_role;
grant execute on function public.zip_publish_stage(uuid),public.deployment_detail(uuid,bigint) to authenticated;
notify pgrst,'reload schema';
commit;
