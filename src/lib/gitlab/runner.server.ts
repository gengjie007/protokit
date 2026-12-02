import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { getAccessToken, gitlabBaseUrl, latestCommit } from "./api.server";

export function previewDomain() {
  const domain = process.env["RUNNER_PREVIEW_DOMAIN"];
  if (
    !domain ||
    !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]+$/.test(domain)
  ) {
    throw new Error("尚未配置全栈预览域名");
  }
  return domain;
}

export function assertPilotBinding(
  projectId: string,
  repository: number | null,
  branch: string | null,
) {
  const allowed = process.env["RUNNER_PILOT_BINDING"];
  if (allowed && allowed !== `${projectId}:${repository}:${branch}`) {
    throw new Error("当前仅开放已登记的 GitLab 灰度项目和分支");
  }
}

export function sandboxPreviewDomain() {
  const domain = process.env["RUNNER_SANDBOX_DIRECT_DOMAIN"];
  return domain && /^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/.test(domain) ? domain : null;
}

export function requirePreviewConfiguration() {
  if (!sandboxPreviewDomain()) previewDomain();
}

type Binding = {
  id: string;
  user_id: string;
  runner_binding_id: string | null;
  gitlab_project_id: number | null;
  gitlab_branch: string | null;
};

export async function enqueueBranchHead(project: Binding, pushSha?: string) {
  assertPilotBinding(
    project.id,
    project.gitlab_project_id,
    project.gitlab_branch,
  );
  requirePreviewConfiguration();
  if (
    !project.runner_binding_id ||
    !project.gitlab_project_id ||
    !project.gitlab_branch
  ) {
    throw new Error("项目未绑定 GitLab 仓库或分支");
  }
  const origin = await gitlabBaseUrl();
  const readBinding =
    process.env["RUNNER_GITLAB_READ_BINDING"] ||
    process.env["RUNNER_PILOT_BINDING"];
  const scopedToken =
    readBinding ===
    `${project.id}:${project.gitlab_project_id}:${project.gitlab_branch}`
      ? process.env["RUNNER_PILOT_GITLAB_READ_TOKEN"]
      : undefined;
  const token = scopedToken || (await getAccessToken(project.user_id));
  const head = await latestCommit(
    token,
    project.gitlab_project_id,
    project.gitlab_branch,
  );
  if (pushSha && head.id !== pushSha) return null;

  const { data, error } = await supabaseAdmin
    .rpc("enqueue_runner_job", {
      p_project: project.id,
      p_binding: project.runner_binding_id,
      p_origin: origin,
      p_sha: head.id,
      p_message: head.title,
      p_author: head.author_name,
    })
    .single();
  if (error) throw error;
  return {
    deploymentId: data.deployment_id,
    version: data.version,
    status: data.status,
  };
}

export async function rollbackDeployment(
  userId: string,
  projectId: string,
  deploymentId: string,
) {
  const { data, error } = await supabaseAdmin.rpc(
    "rollback_runner_deployment",
    {
      p_user: userId,
      p_project: projectId,
      p_id: deploymentId,
    },
  );
  if (error) throw error;
  if (!data) throw new Error("版本已停止或已过回退时间");
}
