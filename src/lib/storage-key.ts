/**
 * Supabase Storage 对象键只允许有限的字符集（字母数字与 `/ ! - _ . * ' ( )`）。
 * 像 `[.]lovable.oauth.consent.tsx` 这类含中括号、空格或中文的文件名会被拒绝，
 * 因此上传时把不安全字符替换掉，并追加短哈希保证唯一性；
 * 逻辑路径（path 字段）保持原样，预览时通过数据库映射回真实对象键。
 */
const SAFE = /^[a-zA-Z0-9!\-_.*'()]+$/;

function hash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function safeStorageKey(path: string): string {
  const segments = path.split("/").map((segment) => {
    if (SAFE.test(segment)) return segment;
    const cleaned = segment.replace(/[^a-zA-Z0-9!\-_.*'()]/g, "_").replace(/^_+/, "") || "f";
    return `${hash(segment)}-${cleaned}`.slice(0, 120);
  });
  return segments.join("/");
}
