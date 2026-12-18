import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { contentTypeFor } from "@/lib/mime";
import { safeStorageKey } from "@/lib/storage-key";
import {
  MAX_FILES,
  MAX_FILE_BYTES,
  MAX_ZIP_BYTES,
  requireHtmlEntry,
  readZipEntries,
  stripSingleRoot,
  stripToHtmlRoot,
  type ExtractedFile,
} from "@/lib/zip";
import {
  downloadArchive,
  fetchRawFile,
  getAccessToken,
  latestCommit,
  listTreeFiles,
} from "./api.server";

/** 拉取仓库根目录下的静态文件（tree + raw 接口），失败再回退到整包归档。 */
async function collectFiles(
  accessToken: string,
  gitlabProjectId: number,
  branch: string,
): Promise<ExtractedFile[]> {
  try {
    const paths = await listTreeFiles(accessToken, gitlabProjectId, branch, ".");
    if (paths.length === 0) throw new Error("仓库中没有可部署的文件");
    if (paths.length > MAX_FILES) throw new Error(`文件数量超出上限（${MAX_FILES}）`);

    const queue = [...paths];
    const files: ExtractedFile[] = [];
    const worker = async () => {
      for (;;) {
        const path = queue.shift();
        if (!path) return;
        const data = await fetchRawFile(accessToken, gitlabProjectId, branch, path);
        if (data.byteLength > MAX_FILE_BYTES) throw new Error(`文件过大：${path}`);
        files.push({ path, data });
      }
    };
    await Promise.all(Array.from({ length: 5 }, worker));
    return requireHtmlEntry(stripToHtmlRoot(files));
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/文件数量|文件过大|没有可部署|缺少 HTML 页面/.test(message)) throw error;

    const archive = await downloadArchive(accessToken, gitlabProjectId, branch);
    if (archive.byteLength > MAX_ZIP_BYTES) throw new Error("代码包超出大小上限（50MB）");
    return requireHtmlEntry(stripToHtmlRoot(stripSingleRoot(readZipEntries(archive))));
  }
}

type ProjectRow = {
  id: string;
  user_id: string;
  gitlab_project_id: number | null;
  gitlab_branch: string | null;
};

type CommitInfo = {
  sha?: string | null;
  message?: string | null;
  author?: string | null;
};

async function recordStep(id: string, step: string, message: string) {
  await supabaseAdmin.rpc("append_deployment_trace", {
    p_id: id, p_lease: null, p_events: [{ step, level: "stage", message }],
  }).abortSignal(AbortSignal.timeout(2000)).then(undefined, () => undefined);
}

/** 上传文件并写入清单。数据库仅自动发布最新的非预览版本。 */
async function publishFiles(
  project: ProjectRow,
  deploymentId: string,
  files: ExtractedFile[],
) {
  const prefix = `${project.user_id}/${project.id}/${deploymentId}`;
  await recordStep(deploymentId, "upload", "获取并校验完成，上传文件数 " + files.length);
  await uploadAll(files, prefix);
  await recordStep(deploymentId, "publish", "上传完成，写入清单并发布");

  const rows = files.map((f) => ({
    deployment_id: deploymentId,
    user_id: project.user_id,
    path: f.path,
    storage_path: `${prefix}/${safeStorageKey(f.path)}`,
    content_type: contentTypeFor(f.path),
    size: f.data.byteLength,
  }));

  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await supabaseAdmin
      .from("deployment_files")
      .insert(rows.slice(i, i + 200));
    if (error) throw error;
  }

  const { error } = await supabaseAdmin
    .from("deployments")
    .update({
      status: "ready",
      error_message: null,
      file_count: files.length,
      total_size: files.reduce((sum, f) => sum + f.data.byteLength, 0),
    })
    .eq("id", deploymentId);

  if (error) throw error;
}

async function markFailed(deploymentId: string, error: unknown) {
  const message = error instanceof Error ? error.message : "部署失败";
  await supabaseAdmin
    .from("deployments")
    .update({ status: "failed", error_message: message.slice(0, 500) })
    .eq("id", deploymentId);
}

/** 从 GitLab 拉取指定分支产物并部署；仓库只有源码时自动触发 CI 构建。 */
export async function deployFromGitlab(
  project: ProjectRow,
  commit?: CommitInfo,
) {
  if (!project.gitlab_project_id || !project.gitlab_branch) {
    throw new Error("项目未绑定 GitLab 仓库或分支");
  }

  const accessToken = await getAccessToken(project.user_id);
  const info =
    commit?.sha && commit?.message
      ? commit
      : await latestCommit(
          accessToken,
          project.gitlab_project_id,
          project.gitlab_branch,
        ).then((c) => ({ sha: c.id, message: c.title, author: c.author_name }));

  const { data: deployment, error: depError } = await supabaseAdmin
    .from("deployments")
    .insert({
      project_id: project.id,
      user_id: project.user_id,
      version: 1,
      status: "uploading",
      source: "gitlab",
      commit_sha: info.sha ?? null,
      commit_message: info.message ?? null,
      triggered_by: info.author ?? null,
    })
    .select()
    .single();
  if (depError || !deployment) throw depError ?? new Error("创建版本失败");

  try {
    const files = await collectFiles(
      accessToken,
      project.gitlab_project_id,
      info.sha ?? project.gitlab_branch,
    );
    await publishFiles(project, deployment.id, files);
    return {
      deploymentId: deployment.id,
      version: deployment.version,
      fileCount: files.length,
      status: "ready",
    };
  } catch (error) {
    await markFailed(deployment.id, error);
    throw error;
  }
}

async function uploadAll(files: ExtractedFile[], prefix: string) {
  const queue = [...files];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const uploadOne = async (file: ExtractedFile) => {
    const contentType = contentTypeFor(file.path);
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const { error } = await supabaseAdmin.storage
        .from("prototypes")
        .upload(`${prefix}/${safeStorageKey(file.path)}`, new Blob([file.data as BlobPart], { type: contentType }), {
          contentType,
          upsert: true,
        });
      if (!error) return;
      lastError = error;
      await sleep(400 * 2 ** attempt + Math.random() * 200);
    }
    const msg = lastError instanceof Error ? lastError.message : "未知错误";
    throw new Error(`上传失败：${file.path}（${msg}）`);
  };

  const worker = async () => {
    for (;;) {
      const file = queue.shift();
      if (!file) return;
      await uploadOne(file);
    }
  };

  await Promise.all(Array.from({ length: 3 }, worker));
}

export async function changeDeployment(
  userId: string,
  input: {
    projectId: string;
    deploymentId: string;
    expected: string | null;
    action: "promote" | "redeploy" | "delete";
  },
) {
  const { projectId, deploymentId, action } = input;
  const { data: project } = await supabaseAdmin
    .from("projects")
    .select("id,user_id,site_type,slug,gitlab_project_id,gitlab_branch")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!project) throw new Error("项目不存在");
  const { data: source } = await supabaseAdmin
    .from("deployments")
    .select("*")
    .eq("project_id", projectId)
    .eq("id", deploymentId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!source) throw new Error("部署不存在");
  if (action === "promote") {
    const { servePreview } = await import("../preview.server");
    const response = await servePreview(project.slug, "", "", deploymentId);
    await response.body?.cancel();
    if (response.status !== (project.site_type === "fullstack" ? 302 : 200))
      throw new Error("版本未就绪，生产环境未变更");
  }
  const fromGit = source.source === "gitlab" && source.source_repo !== null;
  if (
    action === "redeploy" &&
    !fromGit &&
    (source.status !== "ready" || project.site_type === "fullstack")
  )
    throw new Error("没有可用的原始文件或提交，请重新上传或绑定仓库");
  if (
    action === "redeploy" &&
    fromGit &&
    (source.source_repo !== project.gitlab_project_id || !source.commit_sha)
  )
    throw new Error("请先绑定原 GitLab 仓库并确认提交可用");
  const { data: created, error } = await supabaseAdmin.rpc(
    "manage_deployment",
    {
      p_user: userId,
      p_project: projectId,
      p_id: deploymentId,
      p_action: action,
      p_expected: input.expected,
    },
  );
  if (error || !created) throw new Error(error?.message ?? "操作失败，请刷新");
  if (action === "redeploy" && project.site_type === "static") {
    try {
      const files: ExtractedFile[] = [];
      if (fromGit) {
        const token = await getAccessToken(userId);
        files.push(
          ...(await collectFiles(
            token,
            source.source_repo!,
            source.commit_sha!,
          )),
        );
      } else {
        // ZIP and legacy deployments with no verified repository use the retained files.
        for (let offset = 0; offset < source.file_count; offset += 100) {
          const { data, error } = await supabaseAdmin
            .from("deployment_files")
            .select("path,storage_path")
            .eq("deployment_id", source.id)
            .eq("user_id", userId)
            .order("path")
            .range(offset, offset + 99);
          if (error) throw error;
          for (const row of data) {
            if (
              row.storage_path !==
                userId +
                  "/" +
                  projectId +
                  "/" +
                  source.id +
                  "/" +
                  safeStorageKey(row.path) ||
              row.path.split("/").some((part) => part === ".." || part === ".")
            )
              throw new Error("文件路径异常");
            const { data: blob, error } = await supabaseAdmin.storage
              .from("prototypes")
              .download(row.storage_path);
            if (error) throw error;
            files.push({
              path: row.path,
              data: new Uint8Array(await blob.arrayBuffer()),
            });
          }
        }
        if (!files.length || files.length !== source.file_count)
          throw new Error("原始文件不完整，请重新上传");
      }
      await publishFiles(project, created.id, files);
    } catch (error) {
      await markFailed(created.id, error);
      throw error;
    }
  }
  return { version: created.version };
}

export async function publishArchive(project: ProjectRow, files: ExtractedFile[]) {
  const { data, error } = await supabaseAdmin.from("deployments").insert({
    project_id: project.id, user_id: project.user_id, version: 1,
    status: "uploading", file_count: files.length,
    total_size: files.reduce((n, f) => n + f.data.byteLength, 0),
  }).select("id,version").single();
  if (error) throw error;
  try {
    await publishFiles(project, data.id, files);
    return { deploymentId: data.id, version: data.version, status: "ready" };
  } catch (error) {
    await markFailed(data.id, error);
    throw error;
  }
}
