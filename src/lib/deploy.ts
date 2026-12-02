import { supabase } from "@/integrations/supabase/client";
import { contentTypeFor } from "./mime";
import { safeStorageKey } from "./storage-key";
import type { ExtractedFile } from "./archive";

export function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "app";
}

export function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 8);
}

type DeployArgs = {
  userId: string;
  projectId: string;
  files: ExtractedFile[];
  onProgress?: (done: number, total: number) => void;
};

/** 上传一个新版本：写入存储 -> 记录文件 -> 切换为当前版本。 */
export async function deployFiles({ userId, projectId, files, onProgress }: DeployArgs) {
  const { data: last } = await supabase
    .from("deployments")
    .select("version")
    .eq("project_id", projectId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();

  const version = (last?.version ?? 0) + 1;
  const totalSize = files.reduce((sum, f) => sum + f.data.byteLength, 0);

  const { data: deployment, error: depError } = await supabase
    .from("deployments")
    .insert({
      project_id: projectId,
      user_id: userId,
      version,
      status: "uploading",
      file_count: files.length,
      total_size: totalSize,
    })
    .select()
    .single();

  if (depError || !deployment) throw depError ?? new Error("创建版本失败");

  const prefix = `${userId}/${projectId}/${deployment.id}`;
  let done = 0;

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const uploadOne = async (file: ExtractedFile) => {
    const contentType = contentTypeFor(file.path);
    const key = safeStorageKey(file.path);
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const { error } = await supabase.storage
        .from("prototypes")
        .upload(
          `${prefix}/${key}`,
          new Blob([file.data as BlobPart], { type: contentType }),
          { contentType, upsert: true },
        );
      if (!error) return;
      lastError = error;
      // 网关超时/限流等临时错误，退避后重试
      await sleep(500 * 2 ** attempt + Math.random() * 300);
    }
    const msg = lastError instanceof Error ? lastError.message : "未知错误";
    throw new Error(`上传失败：${file.path}（${msg}）`);
  };

  const queue = [...files];
  const worker = async () => {
    for (;;) {
      const file = queue.shift();
      if (!file) return;
      await uploadOne(file);
      done += 1;
      onProgress?.(done, files.length);
    }
  };

  await Promise.all(Array.from({ length: 3 }, worker));


  const rows = files.map((f) => ({
    deployment_id: deployment.id,
    user_id: userId,
    path: f.path,
    storage_path: `${prefix}/${safeStorageKey(f.path)}`,
    content_type: contentTypeFor(f.path),
    size: f.data.byteLength,
  }));

  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await supabase.from("deployment_files").insert(rows.slice(i, i + 200));
    if (error) throw error;
  }

  await supabase.from("deployments").update({ status: "ready" }).eq("id", deployment.id);
  const { error: projError } = await supabase
    .from("projects")
    .update({ current_deployment_id: deployment.id })
    .eq("id", projectId);
  if (projError) throw projError;

  return deployment;
}

/** 删除项目：清空存储对象、部署记录与项目本身。 */
export async function deleteProject(projectId: string) {
  const { data: project, error: projectError } = await supabase.from("projects")
    .select("site_type").eq("id", projectId).single();
  if (projectError) throw projectError;
  if (project.site_type === "fullstack") {
    const { error } = await supabase.from("projects").delete().eq("id", projectId);
    if (error) throw error;
    return;
  }

  const { data: deployments, error: depError } = await supabase
    .from("deployments")
    .select("id")
    .eq("project_id", projectId);
  if (depError) throw depError;

  const deploymentIds = (deployments ?? []).map((d) => d.id);

  if (deploymentIds.length) {
    const { data: fileRows, error: filesError } = await supabase
      .from("deployment_files")
      .select("storage_path")
      .in("deployment_id", deploymentIds);
    if (filesError) throw filesError;

    const paths = (fileRows ?? []).map((f) => f.storage_path);
    for (let i = 0; i < paths.length; i += 100) {
      const { error } = await supabase.storage
        .from("prototypes")
        .remove(paths.slice(i, i + 100));
      if (error) throw error;
    }

    const { error: delFilesError } = await supabase
      .from("deployment_files")
      .delete()
      .in("deployment_id", deploymentIds);
    if (delFilesError) throw delFilesError;

    // 先解除当前版本引用，避免外键约束阻塞
    await supabase.from("projects").update({ current_deployment_id: null }).eq("id", projectId);

    const { error: delDepError } = await supabase
      .from("deployments")
      .delete()
      .eq("project_id", projectId);
    if (delDepError) throw delDepError;
  }

  const { error } = await supabase.from("projects").delete().eq("id", projectId);
  if (error) throw error;
}
