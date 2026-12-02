// 服务端加解密工具：用于保存 GitLab 令牌与签名 OAuth state。
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`缺少环境变量：${name}`);
  return value;
}

async function aesKey(): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(requireEnv("GITLAB_TOKEN_ENC_KEY")),
  );
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export async function encryptToken(plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(), encoder.encode(plaintext)),
  );
  const merged = new Uint8Array(iv.length + ct.length);
  merged.set(iv, 0);
  merged.set(ct, iv.length);
  return toBase64(merged);
}

export async function decryptToken(stored: string): Promise<string> {
  const buf = fromBase64(stored);
  const iv = buf.subarray(0, 12);
  const ct = buf.subarray(12);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await aesKey(), ct);
  return decoder.decode(pt);
}

async function hmacKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(requireEnv("GITLAB_OAUTH_STATE_KEY")),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/** 生成带签名的 OAuth state（内含用户 id 与时间戳）。 */
export async function signState(userId: string): Promise<string> {
  const payload = toBase64(encoder.encode(JSON.stringify({ u: userId, t: Date.now() })));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(), encoder.encode(payload)));
  return `${payload}.${toBase64(sig)}`;
}

export async function verifyState(state: string): Promise<string | null> {
  const [payload, sig] = state.split(".");
  if (!payload || !sig) return null;
  const ok = await crypto.subtle.verify(
    "HMAC",
    await hmacKey(),
    fromBase64(sig),
    encoder.encode(payload),
  );
  if (!ok) return null;
  try {
    const data = JSON.parse(decoder.decode(fromBase64(payload))) as { u: string; t: number };
    if (Date.now() - data.t > 15 * 60 * 1000) return null;
    return data.u;
  } catch {
    return null;
  }
}

/** 定长安全比较。 */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function randomSecret(): string {
  return toBase64(crypto.getRandomValues(new Uint8Array(24))).replace(/[^a-zA-Z0-9]/g, "");
}
