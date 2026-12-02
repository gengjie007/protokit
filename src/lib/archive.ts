import { strFromU8, Unzip, UnzipInflate } from "fflate";
import { createTarDecoder } from "modern-tar";
import { requireHtmlEntry, stripToHtmlRoot } from "./zip.ts";

export const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
export const MAX_EXTRACTED_BYTES = 200 * 1024 * 1024;
export const MAX_FILES = 1500;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

export type ExtractedFile = { path: string; data: Uint8Array };

function archivePath(rawPath: string): string | null {
  const path = rawPath.replace(/^\.\//, "");
  if (!path || path.endsWith("/")) return null;
  if (
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("..") ||
    /^[a-zA-Z]:/.test(path)
  ) {
    throw new Error(`压缩包中包含非法路径：${rawPath}`);
  }
  if (
    path
      .split("/")
      .some(
        (part) =>
          part.startsWith("._") ||
          ["__MACOSX", ".DS_Store", ".git", "Thumbs.db"].includes(part),
      )
  ) {
    return null;
  }
  return path;
}

function complete(files: ExtractedFile[]): ExtractedFile[] {
  if (!files.length) throw new Error("压缩包内没有可用文件");
  const result = requireHtmlEntry(stripToHtmlRoot(files));
  const paths = new Set<string>();
  for (const file of result) {
    if (paths.has(file.path))
      throw new Error(`压缩包中存在重复文件：${file.path}`);
    paths.add(file.path);
  }
  return result;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++)
    value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value >>> 0;
});

function updateCrc(crc: number, chunk: Uint8Array): number {
  for (const byte of chunk) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!;
  return crc;
}

async function zipBytes(file: File): Promise<{
  bytes: Uint8Array;
  entries: Map<string, { crc: number; size: number }>;
}> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (
      view.getUint32(i, true) === 0x06054b50 &&
      i + 22 + view.getUint16(i + 20, true) === bytes.length
    ) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("ZIP 压缩包损坏或格式不正确");
  if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) {
    throw new Error("不支持分卷 ZIP 压缩包");
  }
  const count = view.getUint16(end + 10, true);
  const offset = view.getUint32(end + 16, true);
  if (count === 0xffff || offset === 0xffffffff)
    throw new Error("不支持 ZIP64 压缩包");
  let cursor = offset;
  const entries = new Map<string, { crc: number; size: number }>();
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error("ZIP 压缩包损坏或格式不正确");
    }
    const flags = view.getUint16(cursor + 8, true);
    if (flags & 0x2041) throw new Error("不支持加密压缩包");
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    if (cursor + 46 + nameLength + extraLength + commentLength > end)
      throw new Error("ZIP 压缩包损坏或格式不正确");
    const name = strFromU8(
      bytes.subarray(cursor + 46, cursor + 46 + nameLength),
      !(flags & 2048),
    );
    if (entries.has(name)) throw new Error(`压缩包中存在重复文件：${name}`);
    entries.set(name, {
      crc: view.getUint32(cursor + 16, true),
      size: view.getUint32(cursor + 24, true),
    });
    const host = bytes[cursor + 5];
    const mode = view.getUint32(cursor + 38, true) >>> 16;
    const type = mode & 0xf000;
    if (
      (host === 3 || host === 19) &&
      type &&
      type !== 0x8000 &&
      type !== 0x4000
    ) {
      throw new Error("压缩包中包含不支持的链接或特殊文件");
    }
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  if (cursor > end) throw new Error("ZIP 压缩包损坏或格式不正确");
  return { bytes, entries };
}

async function extractZip(file: File): Promise<ExtractedFile[]> {
  const { bytes, entries } = await zipBytes(file);
  const files: ExtractedFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  let count = 0;
  const unzip = new Unzip((entry) => {
    const expected = entries.get(entry.name);
    if (!expected || seen.has(entry.name))
      throw new Error("ZIP 压缩包损坏或格式不正确");
    seen.add(entry.name);
    const path = archivePath(entry.name);
    if (!path) return;
    if (++count > MAX_FILES)
      throw new Error(`文件数量超出上限（${MAX_FILES}）`);
    if (
      entry.originalSize !== undefined &&
      entry.originalSize > MAX_FILE_BYTES
    ) {
      throw new Error(`文件过大：${path}`);
    }

    const chunks: Uint8Array[] = [];
    let size = 0;
    let crc = 0xffffffff;
    entry.ondata = (error, chunk, final) => {
      if (error) throw error;
      size += chunk.length;
      total += chunk.length;
      crc = updateCrc(crc, chunk);
      if (size > MAX_FILE_BYTES) throw new Error(`文件过大：${path}`);
      if (total > MAX_EXTRACTED_BYTES)
        throw new Error("解压后文件总量超过 200 MiB 上限");
      chunks.push(chunk);
      if (final) {
        if (size !== expected.size || (crc ^ 0xffffffff) >>> 0 !== expected.crc)
          throw new Error(`ZIP 文件损坏：${path}`);
        const data = new Uint8Array(size);
        let offset = 0;
        for (const part of chunks) {
          data.set(part, offset);
          offset += part.length;
        }
        files.push({ path, data });
      }
    };
    entry.start();
  });
  unzip.register(UnzipInflate);

  for (let offset = 0; offset < bytes.length; offset += 65536) {
    unzip.push(bytes.subarray(offset, offset + 65536));
  }
  unzip.push(new Uint8Array(), true);
  if (seen.size !== entries.size) throw new Error("ZIP 压缩包损坏或格式不正确");
  return complete(files);
}

async function extractTar(file: File, gzip: boolean): Promise<ExtractedFile[]> {
  const files: ExtractedFile[] = [];
  let total = 0;
  if (gzip && typeof DecompressionStream === "undefined") {
    throw new Error("当前浏览器不支持 .tar.gz/.tgz 解压，请改用 .zip 或 .tar");
  }
  const source = gzip
    ? file.stream().pipeThrough(new DecompressionStream("gzip"))
    : file.stream();

  const entries = source
    .pipeThrough(createTarDecoder({ strict: true }))
    .getReader();
  for (;;) {
    const { done, value: entry } = await entries.read();
    if (done) break;
    if (entry.header.type === "directory") {
      await entry.body.cancel();
      continue;
    }
    if (entry.header.type && entry.header.type !== "file") {
      await entry.body.cancel();
      throw new Error(`压缩包中包含不支持的文件类型：${entry.header.name}`);
    }
    const path = archivePath(entry.header.name);
    if (!path) {
      await entry.body.cancel();
      continue;
    }
    if (files.length >= MAX_FILES)
      throw new Error(`文件数量超出上限（${MAX_FILES}）`);
    if (entry.header.size > MAX_FILE_BYTES)
      throw new Error(`文件过大：${path}`);
    if (total + entry.header.size > MAX_EXTRACTED_BYTES) {
      throw new Error("解压后文件总量超过 200 MiB 上限");
    }

    const data = new Uint8Array(entry.header.size);
    let offset = 0;
    const reader = entry.body.getReader();
    for (;;) {
      const { done: bodyDone, value: chunk } = await reader.read();
      if (bodyDone) break;
      if (offset + chunk.length > data.length)
        throw new Error(`文件大小不正确：${path}`);
      data.set(chunk, offset);
      offset += chunk.length;
    }
    if (offset !== data.length) throw new Error(`文件大小不正确：${path}`);
    total += offset;
    files.push({ path, data });
  }
  return complete(files);
}

export async function extractArchive(file: File): Promise<ExtractedFile[]> {
  const name = file.name.toLowerCase();
  if (!/\.(zip|tar|tar\.gz|tgz)$/.test(name)) {
    throw new Error("请上传 .zip、.tar、.tar.gz 或 .tgz 文件");
  }
  if (file.size > MAX_ARCHIVE_BYTES) throw new Error("压缩包超过 50 MiB 上限");
  if (name.endsWith(".zip")) return extractZip(file);
  return extractTar(file, name.endsWith(".tar.gz") || name.endsWith(".tgz"));
}
