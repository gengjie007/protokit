ALTER TABLE public.gitlab_settings
  ADD COLUMN IF NOT EXISTS instance_url text,
  ADD COLUMN IF NOT EXISTS app_id text,
  ADD COLUMN IF NOT EXISTS app_secret_ciphertext text;