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

async function nextVersion(projectId: string) {
  const { data: last } = await supabaseAdmin
    .from("deployments")
    .select("version")
    .eq("project_id", projectId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (last?.version ?? 0) + 1;
}

/** 上传文件、写入清单并把该版本切为当前版本。 */
async function publishFiles(project: ProjectRow, deploymentId: string, files: ExtractedFile[]) {
  const prefix = `${project.user_id}/${project.id}/${deploymentId}`;
  await uploadAll(files, prefix);

  const rows = files.map((f) => ({
    deployment_id: deploymentId,
    user_id: project.user_id,
    path: f.path,
    storage_path: `${prefix}/${safeStorageKey(f.path)}`,
    content_type: contentTypeFor(f.path),
    size: f.data.byteLength,
  }));

  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await supabaseAdmin.from("deployment_files").insert(rows.slice(i, i + 200));
    if (error) throw error;
  }

  await supabaseAdmin
    .from("deployments")
    .update({
      status: "ready",
      error_message: null,
      file_count: files.length,
      total_size: files.reduce((sum, f) => sum + f.data.byteLength, 0),
    })
    .eq("id", deploymentId);

  await supabaseAdmin
    .from("projects")
    .update({ current_deployment_id: deploymentId, updated_at: new Date().toISOString() })
    .eq("id", project.id);
}

async function markFailed(deploymentId: string, error: unknown) {
  const message = error instanceof Error ? error.message : "部署失败";
  await supabaseAdmin
    .from("deployments")
    .update({ status: "failed", error_message: message.slice(0, 500) })
    .eq("id", deploymentId);
}

/** 从 GitLab 拉取指定分支产物并部署；仓库只有源码时自动触发 CI 构建。 */
export async function deployFromGitlab(project: ProjectRow, commit?: CommitInfo) {
  if (!project.gitlab_project_id || !project.gitlab_branch) {
    throw new Error("项目未绑定 GitLab 仓库或分支");
  }

  const accessToken = await getAccessToken(project.user_id);
  const info =
    commit?.sha && commit?.message
      ? commit
      : await latestCommit(accessToken, project.gitlab_project_id, project.gitlab_branch).then(
          (c) => ({ sha: c.id, message: c.title, author: c.author_name }),
        );

  const version = await nextVersion(project.id);

  const { data: deployment, error: depError } = await supabaseAdmin
    .from("deployments")
    .insert({
      project_id: project.id,
      user_id: project.user_id,
      version,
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
      project.gitlab_branch,
    );
    await publishFiles(project, deployment.id, files);
    return { deploymentId: deployment.id, version, fileCount: files.length, status: "ready" };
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
