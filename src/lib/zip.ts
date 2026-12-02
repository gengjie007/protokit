import { unzipSync } from "fflate";

export const MAX_ZIP_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_FILES = 1500;
export const MAX_FILE_BYTES = 20 * 1024 * 1024; // 20 MB per file

export type ExtractedFile = { path: string; data: Uint8Array };

function isSafePath(path: string): boolean {
  if (!path || path.startsWith("/") || path.includes("\\")) return false;
  if (path.includes("..")) return false;
  if (/^[a-zA-Z]:/.test(path)) return false;
  return true;
}

function shouldSkip(path: string): boolean {
  const parts = path.split("/");
  return parts.some(
    (p) => p === "__MACOSX" || p === ".DS_Store" || p === ".git" || p === "Thumbs.db",
  );
}

/** 解压并做路径与体积校验（不做目录剥离）。 */
export function readZipEntries(buffer: ArrayBuffer): ExtractedFile[] {
  const entries = unzipSync(new Uint8Array(buffer));
  const files: ExtractedFile[] = [];

  for (const [rawPath, data] of Object.entries(entries)) {
    const path = rawPath.replace(/^\.\//, "");
    if (!path || path.endsWith("/")) continue;
    if (shouldSkip(path)) continue;
    if (!isSafePath(path)) throw new Error(`压缩包中包含非法路径：${rawPath}`);
    if (data.byteLength > MAX_FILE_BYTES) throw new Error(`文件过大：${path}`);
    files.push({ path, data });
  }

  if (files.length === 0) throw new Error("压缩包内没有可用文件");
  if (files.length > MAX_FILES) throw new Error(`文件数量超出上限（${MAX_FILES}）`);
  return files;
}

/** 逐层剥离单一外层目录，直到根目录出现 HTML 页面。 */
export function stripToHtmlRoot(input: ExtractedFile[]): ExtractedFile[] {
  let files = input;
  while (!files.some((f) => /^[^/]+\.html?$/i.test(f.path))) {
    const roots = new Set(files.map((f) => f.path.split("/")[0]));
    if (roots.size !== 1) break;
    const root = `${[...roots][0]}/`;
    if (!files.every((f) => f.path.startsWith(root))) break;
    files = files.map((f) => ({ ...f, path: f.path.slice(root.length) }));
  }
  return files;
}

/**
 * 本站只支持静态 HTML 项目：至少需要一个 HTML 页面。
 */
export function requireHtmlEntry(files: ExtractedFile[]): ExtractedFile[] {
  if (files.some((f) => /\.html?$/i.test(f.path))) return files;

  const rootEntries = [
    ...new Set(
      files.map((f) => {
        const parts = f.path.split("/");
        const first = parts[0] ?? f.path;
        return parts.length > 1 ? `${first}/` : first;
      }),
    ),
  ]
    .sort((a, b) => a.localeCompare(b))
    .slice(0, 30);

  throw new Error(
    `压缩包中缺少 HTML 页面，无法部署。请至少包含一个 .html 或 .htm 文件。当前根目录内容：${rootEntries.join("、")}`,
  );
}


/** 剥掉 GitLab 归档的顶层目录。 */
export function stripSingleRoot(files: ExtractedFile[]): ExtractedFile[] {
  const roots = new Set(files.map((f) => f.path.split("/")[0]));
  if (roots.size !== 1) return files;
  const root = `${[...roots][0]}/`;
  if (!files.every((f) => f.path.startsWith(root))) return files;
  return files.map((f) => ({ ...f, path: f.path.slice(root.length) }));
}

/** 只保留构建产物目录内容（`.` 表示仓库根目录）。 */
export function pickBuildDir(files: ExtractedFile[], buildDir: string): ExtractedFile[] {
  const dir = (buildDir || ".").trim().replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
  if (!dir || dir === ".") return files;
  if (!isSafePath(`${dir}/x`)) throw new Error(`产物目录不合法：${buildDir}`);
  const prefix = `${dir}/`;
  const picked = files
    .filter((f) => f.path.startsWith(prefix))
    .map((f) => ({ ...f, path: f.path.slice(prefix.length) }));
  if (picked.length === 0) {
    const roots = [...new Set(files.map((f) => f.path.split("/")[0]))].slice(0, 15).join("、");
    throw new Error(`仓库中找不到产物目录：${dir}（仓库根目录包含：${roots}）`);
  }
  return picked;
}
