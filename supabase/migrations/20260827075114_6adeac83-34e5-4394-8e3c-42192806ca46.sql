ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS auto_ci boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS ci_job_name text;

ALTER TABLE public.deployments
  ADD COLUMN IF NOT EXISTS pipeline_id bigint;

CREATE INDEX IF NOT EXISTS deployments_pipeline_id_idx ON public.deployments (pipeline_id);