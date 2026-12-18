-- Run after the CLI migration using an administrative test connection.
begin;
do $$
declare
 owner_id uuid := (select id from auth.users limit 1);
 token_id_test uuid;
begin
 assert owner_id is not null;
 assert not has_table_privilege('anon','public.cli_tokens','select');
 assert not has_table_privilege('authenticated','public.cli_tokens','insert');
 assert not has_table_privilege('authenticated','public.cli_audit','select');
 assert has_table_privilege('service_role','public.cli_tokens','select,insert,update');
 insert into public.cli_tokens(user_id,name,digest,scopes,expires_at)
 values(owner_id,'test',gen_random_uuid()::text,array['read'],now()+interval '1 day')
 returning id into token_id_test;
 insert into public.cli_audit(token_id,operation,request_key) values(token_id_test,'test','retry');
 begin
  insert into public.cli_audit(token_id,operation,request_key) values(token_id_test,'test','retry');
  raise exception 'duplicate key accepted';
 exception when unique_violation then null;
 end;
 begin
  update public.cli_tokens set deleted_at=now() where id=token_id_test;
  raise exception 'active token deleted';
 exception when check_violation then null;
 end;
 update public.cli_tokens set revoked_at=now() where id=token_id_test;
 assert not exists(select 1 from public.cli_tokens where id=token_id_test and revoked_at is null and expires_at>now());
 update public.cli_tokens set deleted_at=now() where id=token_id_test and user_id=owner_id and revoked_at is not null;
 assert not exists(select 1 from public.cli_tokens where id=token_id_test and deleted_at is null);
 assert exists(select 1 from public.cli_audit where token_id=token_id_test);
end $$;
rollback;
