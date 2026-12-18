import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  authorizeUrl,
  deleteWebhook,
  ensureWebhook,
  getAccessToken,
  listBranches,
  listGitlabProjects,
  requireBranch,
} from "./api.server";
import { randomSecret, signState } from "./crypto.server";
import { deployFromGitlab } from "./deploy.server";
import { assertPilotBinding, enqueueBranchHead, requirePreviewConfiguration } from "./runner.server";
import { currentOrigin, webhookOrigin } from "./origin.server";

export async function buildAuthorizeUrl(userId: string) {
  const state = await signState(userId);
  return { url: await authorizeUrl(currentOrigin(), state) };
}

export async function readStatus(userId: string) {
  const { data } = await supabaseAdmin
    .from("gitlab_connections")
    .select("gitlab_username, instance_url, created_at")
    .eq("user_id", userId)
    .maybeSingle();
  return {
    connected: Boolean(data),
    username: data?.gitlab_username ?? null,
    instanceUrl: data?.instance_url ?? null,
  };
}

export async function removeConnection(userId: string) {
  const { error } = await supabaseAdmin.from("gitlab_connections").delete().eq("user_id", userId);
  if (error) throw error;
  return { ok: true };
}

export async function searchProjects(userId: string, search: string) {
  const token = await getAccessToken(userId);
  const projects = await listGitlabProjects(token, search);
  return projects.map((p) => ({
    id: p.id,
    path: p.path_with_namespace,
    defaultBranch: p.default_branch,
  }));
}

export async function branchesOf(userId: string, gitlabProjectId: number) {
  const token = await getAccessToken(userId);
  return listBranches(token, gitlabProjectId);
}

async function ownedProject(userId: string, projectId: string) {
  const { data, error } = await supabaseAdmin
    .from("projects")
    .select(
      "id, user_id, gitlab_project_id, gitlab_branch, webhook_id, webhook_secret, site_type, source, runner_binding_id",
    )
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("项目不存在");
  return data;
}

export async function linkProject(
  userId: string,
  input: {
    projectId: string;
    gitlabProjectId: number;
    gitlabPath: string;
    branch: string;
  },
) {
  const project = await ownedProject(userId, input.projectId);
  const token = await getAccessToken(userId);
  const fullstack = project.site_type === "fullstack";
  if (!fullstack && project.source !== "gitlab") throw new Error("静态项目请上传构建产物");
  const sameBinding = project.gitlab_project_id === input.gitlabProjectId && project.gitlab_branch === input.branch;
  if (fullstack) {
    assertPilotBinding(project.id, input.gitlabProjectId, input.branch);
    requirePreviewConfiguration();
  }
  await requireBranch(token, input.gitlabProjectId, input.branch);
  const bindingId = fullstack ? (sameBinding && project.runner_binding_id || crypto.randomUUID()) : null;
  const secret = (sameBinding && project.webhook_secret) || randomSecret();
  const hookId = await ensureWebhook(
    token,
    input.gitlabProjectId,
    webhookOrigin(),
    secret,
    project.gitlab_project_id === input.gitlabProjectId ? project.webhook_id : null,
  );

  const { error } = await supabaseAdmin
    .from("projects")
    .update({
      source: "gitlab",
      ...(fullstack && !sameBinding ? { runner_target_id: null } : {}),
      runner_binding_id: bindingId,
      gitlab_project_id: input.gitlabProjectId,
      gitlab_path: input.gitlabPath,
      gitlab_branch: input.branch,
      build_dir: ".",
      auto_ci: false,
      ci_job_name: null,
      webhook_secret: secret,
      webhook_id: hookId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", input.projectId)
    .eq("user_id", userId);
  if (error) throw error;
  if (project.gitlab_project_id && project.gitlab_project_id !== input.gitlabProjectId && project.webhook_id) {
    await deleteWebhook(token, project.gitlab_project_id, project.webhook_id).catch(() => undefined);
  }
  if (fullstack) {
    const deployment = await enqueueBranchHead({
      id: project.id,
      user_id: project.user_id,
      runner_binding_id: bindingId,
      gitlab_project_id: input.gitlabProjectId,
      gitlab_branch: input.branch,
    });
    return { ok: true, ...deployment };
  }
  return { ok: true };
}

export async function unlinkProject(userId: string, projectId: string) {
  const project = await ownedProject(userId, projectId);
  if (project.site_type === "fullstack") await cleanupProjectBinding(userId, projectId);
  const { error } = await supabaseAdmin
    .from("projects")
    .update({
      source: "upload",
      ...(project.site_type === "fullstack"
        ? { runner_binding_id: null, runner_target_id: null }
        : {}),
      gitlab_project_id: null,
      gitlab_path: null,
      gitlab_branch: null,
      webhook_id: null,
      webhook_secret: null,
    })
    .eq("id", projectId)
    .eq("user_id", userId);
  if (error) throw error;
  return { ok: true };
}

/** 删除项目前自动清理 GitLab 绑定：移除已注册的 webhook。失败不阻塞删除流程。 */
export async function cleanupProjectBinding(userId: string, projectId: string) {
  const project = await ownedProject(userId, projectId);
  if (!project.gitlab_project_id || !project.webhook_id) return { cleaned: false };

  try {
    const token = await getAccessToken(userId);
    await deleteWebhook(token, project.gitlab_project_id, project.webhook_id);
    return { cleaned: true };
  } catch (error) {
    console.error("[gitlab] webhook cleanup failed", error);
    return { cleaned: false };
  }
}

export async function syncProject(userId: string, projectId: string) {
  const project = await ownedProject(userId, projectId);

  if (project.site_type === "fullstack") {
    assertPilotBinding(project.id, project.gitlab_project_id, project.gitlab_branch);
  }

  // 顺带把 Webhook 指向当前的公开地址，修复历史上注册到预览域名的钩子。
  if (project.gitlab_project_id) {
    try {
      const token = await getAccessToken(userId);
      const secret = project.webhook_secret ?? randomSecret();
      const hookId = await ensureWebhook(
        token,
        project.gitlab_project_id,
        webhookOrigin(),
        secret,
        project.webhook_id,
      );
      await supabaseAdmin
        .from("projects")
        .update({ webhook_secret: secret, webhook_id: hookId })
        .eq("id", projectId)
        .eq("user_id", userId);
    } catch (error) {
      console.error("[gitlab] webhook refresh failed", error);
    }
  }

  if (project.site_type === "fullstack") {
    const result = await enqueueBranchHead(project);
    if (!result) throw new Error("未找到可发布的提交");
    return { ...result, fileCount: null };
  }
  const result = await deployFromGitlab({
    id: project.id,
    user_id: project.user_id,
    gitlab_project_id: project.gitlab_project_id,
    gitlab_branch: project.gitlab_branch,
  });
  return result;
}
