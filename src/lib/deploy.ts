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
export async function deployFiles({
  userId,
  projectId,
  files,
  onProgress,
}: DeployArgs) {
  const totalSize = files.reduce((sum, f) => sum + f.data.byteLength, 0);

  const { data: deployment, error: depError } = await supabase
    .from("deployments")
    .insert({
      project_id: projectId,
      user_id: userId,
      version: 1, // Assigned atomically by the database.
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

  try {
    await Promise.all(Array.from({ length: 3 }, worker));

    await supabase.rpc("zip_publish_stage", { p_id: deployment.id })
      .abortSignal(AbortSignal.timeout(2000)).then(undefined, () => undefined);
    const rows = files.map((f) => ({
      deployment_id: deployment.id,
      user_id: userId,
      path: f.path,
      storage_path: `${prefix}/${safeStorageKey(f.path)}`,
      content_type: contentTypeFor(f.path),
      size: f.data.byteLength,
    }));

    for (let i = 0; i < rows.length; i += 200) {
      const { error } = await supabase
        .from("deployment_files")
        .insert(rows.slice(i, i + 200));
      if (error) throw error;
    }

    const { error } = await supabase
      .from("deployments")
      .update({ status: "ready" })
      .eq("id", deployment.id);
    if (error) throw error;
  } catch (error) {
    await supabase
      .from("deployments")
      .update({ status: "failed", error_message: "上传失败，请重新上传 ZIP" })
      .eq("id", deployment.id);
    throw error;
  }

  return deployment;
}

/** 级联删除版本，Runner 根据独立的清理队列释放存储和沙箱。 */
export async function deleteProject(projectId: string) {
  const { error } = await supabase
    .from("projects")
    .delete()
    .eq("id", projectId);
  if (error) throw error;
}
