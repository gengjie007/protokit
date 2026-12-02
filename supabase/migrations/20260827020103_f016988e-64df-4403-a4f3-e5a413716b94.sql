CREATE TABLE public.gitlab_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  instance_url text NOT NULL,
  access_token_ciphertext text NOT NULL,
  refresh_token_ciphertext text,
  expires_at timestamptz,
  gitlab_username text,
  gitlab_user_id bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, DELETE ON public.gitlab_connections TO authenticated;
GRANT ALL ON public.gitlab_connections TO service_role;
ALTER TABLE public.gitlab_connections ENABLE ROW LEVEL SECURITY;

CREATE POLICY "own connection read" ON public.gitlab_connections
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "own connection delete" ON public.gitlab_connections
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

ALTER TABLE public.projects
  ADD COLUMN source text NOT NULL DEFAULT 'upload',
  ADD COLUMN gitlab_project_id bigint,
  ADD COLUMN gitlab_path text,
  ADD COLUMN gitlab_branch text,
  ADD COLUMN build_dir text NOT NULL DEFAULT 'dist',
  ADD COLUMN webhook_secret text,
  ADD COLUMN webhook_id bigint;

ALTER TABLE public.projects
  ADD CONSTRAINT projects_source_check CHECK (source IN ('upload','gitlab'));

ALTER TABLE public.deployments
  ADD COLUMN source text NOT NULL DEFAULT 'upload',
  ADD COLUMN commit_sha text,
  ADD COLUMN commit_message text,
  ADD COLUMN triggered_by text,
  ADD COLUMN error_message text;

CREATE INDEX idx_projects_gitlab ON public.projects (gitlab_project_id, gitlab_branch);