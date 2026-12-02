do $$ begin
  create type public.app_role as enum ('admin', 'user');
exception when duplicate_object then null; end $$;

create table if not exists public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.app_role not null,
  created_at timestamptz not null default now(),
  unique (user_id, role)
);

grant select on public.user_roles to authenticated;
grant all on public.user_roles to service_role;

alter table public.user_roles enable row level security;

drop policy if exists "users read own roles" on public.user_roles;
create policy "users read own roles" on public.user_roles
  for select to authenticated using (user_id = auth.uid());

create or replace function public.has_role(_user_id uuid, _role public.app_role)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.user_roles where user_id = _user_id and role = _role)
$$;

create table if not exists public.gitlab_settings (
  id boolean primary key default true,
  callback_urls text[] not null default '{}',
  active_redirect_uri text,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  constraint gitlab_settings_singleton check (id)
);

grant select on public.gitlab_settings to authenticated;
grant all on public.gitlab_settings to service_role;

alter table public.gitlab_settings enable row level security;

drop policy if exists "authenticated read gitlab settings" on public.gitlab_settings;
create policy "authenticated read gitlab settings" on public.gitlab_settings
  for select to authenticated using (true);

drop policy if exists "admins write gitlab settings" on public.gitlab_settings;
create policy "admins write gitlab settings" on public.gitlab_settings
  for all to authenticated
  using (public.has_role(auth.uid(), 'admin'))
  with check (public.has_role(auth.uid(), 'admin'));

insert into public.gitlab_settings (id) values (true) on conflict (id) do nothing;

insert into public.user_roles (user_id, role)
select id, 'admin'::public.app_role from auth.users order by created_at asc limit 1
on conflict do nothing;