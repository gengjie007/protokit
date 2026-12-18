create table public.cli_tokens (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users on delete cascade,
 name text not null, digest text not null unique,
 scopes text[] not null, projects uuid[],
 created_at timestamptz not null default now(), expires_at timestamptz not null,
 last_used_at timestamptz, revoked_at timestamptz,
 check (projects is null or cardinality(projects)>0)
);
create index cli_tokens_owner on public.cli_tokens(user_id);
create table public.cli_audit (
 id uuid primary key default gen_random_uuid(),
 token_id uuid not null references public.cli_tokens on delete cascade,
 created_at timestamptz not null default now(), operation text not null,
 request_key text, fingerprint text, status int, result jsonb,
 unique(token_id,request_key)
);
alter table public.cli_tokens enable row level security;
alter table public.cli_audit enable row level security;
revoke all on public.cli_tokens,public.cli_audit from public,anon,authenticated;
grant select,insert,update on public.cli_tokens,public.cli_audit to service_role;
grant select on public.deployment_stages,public.deployment_logs to service_role;
