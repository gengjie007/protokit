import { supabaseAdmin } from "@/integrations/supabase/client.server";

export type GitlabSettings = {
  callbackUrls: string[];
  activeRedirectUri: string | null;
  updatedAt: string | null;
  instanceUrl: string | null;
  appId: string | null;
  appSecretCiphertext: string | null;
};

const EMPTY: GitlabSettings = {
  callbackUrls: [],
  activeRedirectUri: null,
  updatedAt: null,
  instanceUrl: null,
  appId: null,
  appSecretCiphertext: null,
};

export async function readGitlabSettings(): Promise<GitlabSettings> {
  const { data, error } = await supabaseAdmin
    .from("gitlab_settings")
    .select("callback_urls, active_redirect_uri, updated_at, instance_url, app_id, app_secret_ciphertext")
    .eq("id", true)
    .maybeSingle();
  if (error) throw error;
  if (!data) return EMPTY;
  return {
    callbackUrls: data.callback_urls ?? [],
    activeRedirectUri: data.active_redirect_uri,
    updatedAt: data.updated_at,
    instanceUrl: data.instance_url,
    appId: data.app_id,
    appSecretCiphertext: data.app_secret_ciphertext,
  };
}


export async function isAdmin(userId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("user_roles")
    .select("role")
    .eq("user_id", userId)
    .eq("role", "admin")
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

export async function requireAdmin(userId: string) {
  if (!(await isAdmin(userId))) throw new Error("仅管理员可修改该配置");
}

export function normalizeUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

/** 校验一条回调地址是否是合法的 https/http 绝对地址。 */
export function validateCallbackUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "必须是 http(s) 地址";
    if (url.search || url.hash) return "不能包含查询参数或哈希";
    return null;
  } catch {
    return "不是合法的 URL";
  }
}

export type RedirectUriAnalysis = {
  issues: string[];
  nextSteps: string[];
};

/** 逐项比对配置地址与生效地址，给出可操作的修复建议。 */
export function analyzeRedirectUriMismatch(
  configured: string,
  effective: string,
): RedirectUriAnalysis {
  const issues: string[] = [];
  const nextSteps: string[] = [];

  try {
    const a = new URL(configured);
    const b = new URL(effective);

    if (a.protocol !== b.protocol) {
      issues.push(`协议不一致：配置为 ${a.protocol}，实际使用 ${b.protocol}`);
      nextSteps.push(`请把 GitLab 应用 Callback URL 的协议改为 ${b.protocol.replace(":", "")}://`);
    }
    if (a.host !== b.host) {
      issues.push(`域名不一致：配置为 ${a.host}，实际使用 ${b.host}`);
      nextSteps.push(`请把 GitLab 应用 Callback URL 的域名改为 ${b.host}`);
    }
    if (a.pathname !== b.pathname) {
      issues.push(`路径不一致：配置为 ${a.pathname}，实际使用 ${b.pathname}`);
      nextSteps.push(`请把 GitLab 应用 Callback URL 的路径改为 ${b.pathname}`);
    }
  } catch {
    issues.push("配置地址格式不正确，无法逐项比对");
    nextSteps.push("请在本站设置页重新输入合法的 http(s) 回调地址");
  }

  if (issues.length === 0 && normalizeUrl(configured) !== effective) {
    issues.push("配置的回调地址与 OAuth 实际使用的 redirect_uri 不一致（可能包含多余空格或斜杠）");
    nextSteps.push(`请把 GitLab 应用 Callback URL 改为：${effective}`);
  }

  return { issues, nextSteps };
}

export async function writeGitlabSettings(userId: string, input: { callbackUrl: string }) {
  await requireAdmin(userId);
  const callbackUrl = normalizeUrl(input.callbackUrl);
  if (!callbackUrl) throw new Error("回调地址不能为空");
  const problem = validateCallbackUrl(callbackUrl);
  if (problem) throw new Error(`回调地址无效：${problem}`);

  const { error } = await supabaseAdmin.from("gitlab_settings").upsert(
    {
      id: true,
      callback_urls: [callbackUrl],
      active_redirect_uri: null,
      updated_at: new Date().toISOString(),
      updated_by: userId,
    },
    { onConflict: "id" },
  );
  if (error) throw error;
  return { ok: true };
}

export type GitlabAppInput = {
  instanceUrl: string;
  appId: string;
  /** 留空表示不修改已保存的密钥。 */
  appSecret?: string | undefined;
};

/** 保存全局 GitLab 应用信息（实例地址 / 应用 ID / 应用密钥）。 */
export async function writeGitlabApp(userId: string, input: GitlabAppInput) {
  await requireAdmin(userId);

  const instanceUrl = normalizeUrl(input.instanceUrl);
  let host: string;
  try {
    const parsed = new URL(instanceUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("必须是 http(s) 地址");
    }
    host = `${parsed.protocol}//${parsed.host}`;
  } catch {
    throw new Error("GitLab 实例地址无效，请填写如 https://gitlab.com");
  }

  const appId = input.appId.trim();
  if (!appId) throw new Error("应用 ID 不能为空");

  const patch: Record<string, unknown> = {
    id: true,
    instance_url: host,
    app_id: appId,
    updated_at: new Date().toISOString(),
    updated_by: userId,
  };

  const secret = input.appSecret?.trim();
  if (secret) {
    const { encryptToken } = await import("./gitlab/crypto.server");
    patch["app_secret_ciphertext"] = await encryptToken(secret);
  }

  const { error } = await supabaseAdmin
    .from("gitlab_settings")
    .upsert(patch as never, { onConflict: "id" });
  if (error) throw error;
  return { ok: true };
}

export type GitlabAppTestResult = {
  ok: boolean;
  instanceUrl: string | null;
  redirectUri: string | null;
  checks: { name: string; ok: boolean; detail: string }[];
};

/** 测试全局 GitLab 应用配置：实例是否可达、应用 ID/密钥是否被 GitLab 接受。 */
export async function testGitlabApp(
  userId: string,
  input: {
    instanceUrl?: string | undefined;
    appId?: string | undefined;
    appSecret?: string | undefined;
  },
): Promise<GitlabAppTestResult> {
  await requireAdmin(userId);
  const settings = await readGitlabSettings();
  const checks: GitlabAppTestResult["checks"] = [];

  const instanceUrl = input.instanceUrl?.trim() || settings.instanceUrl || process.env["GITLAB_INSTANCE_URL"] || null;
  const appId = input.appId?.trim() || settings.appId || process.env["GITLAB_APP_ID"] || null;
  let appSecret: string | null = input.appSecret?.trim() || null;
  if (!appSecret && settings.appSecretCiphertext) {
    try {
      const { decryptToken } = await import("./gitlab/crypto.server");
      appSecret = await decryptToken(settings.appSecretCiphertext);
    } catch {
      appSecret = null;
      checks.push({ name: "应用密钥解密", ok: false, detail: "已保存的密钥无法解密，请重新填写并保存" });
    }
  } else if (!appSecret) {
    appSecret = process.env["GITLAB_APP_SECRET"] ?? null;
  }
  const redirectUri = settings.callbackUrls[0] ?? null;

  checks.push({
    name: "实例地址",
    ok: Boolean(instanceUrl),
    detail: instanceUrl ?? "未配置，请填写如 https://gitlab.com",
  });
  checks.push({ name: "应用 ID", ok: Boolean(appId), detail: appId ? "已配置" : "未配置" });
  checks.push({
    name: "应用密钥",
    ok: Boolean(appSecret),
    detail: appSecret ? "已配置（加密存储）" : "未配置，请填写后保存",
  });
  checks.push({
    name: "回调地址",
    ok: Boolean(redirectUri),
    detail: redirectUri ?? "未配置（不影响实例与应用凭据测试）",
  });

  if (!instanceUrl || !appId || !appSecret) {
    return { ok: false, instanceUrl, redirectUri, checks };
  }

  const base = normalizeUrl(instanceUrl);

  // 1) 实例可达性
  try {
    const res = await fetch(`${base}/api/v4/version`, {
      headers: { Accept: "application/json", "User-Agent": "prototype-deployer" },
    });
    if (res.status === 200 || res.status === 401 || res.status === 403) {
      checks.push({ name: "实例可达性", ok: true, detail: `GitLab API 响应正常（HTTP ${res.status}）` });
    } else {
      checks.push({
        name: "实例可达性",
        ok: false,
        detail: `GitLab API 返回 HTTP ${res.status}，请确认地址是否为 GitLab 实例根地址`,
      });
      return { ok: false, instanceUrl: base, redirectUri, checks };
    }
  } catch (e) {
    checks.push({
      name: "实例可达性",
      ok: false,
      detail: `无法访问 ${base}/api/v4/version：${e instanceof Error ? e.message : String(e)}`,
    });
    return { ok: false, instanceUrl: base, redirectUri, checks };
  }

  // 2) 应用 ID / 密钥有效性：用一个必然无效的 code 换取 token，
  //    GitLab 会先校验 client_id/client_secret，凭据错误返回 invalid_client。
  try {
    const res = await fetch(`${base}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: appId,
        client_secret: appSecret,
        code: "connection-test-invalid-code",
        grant_type: "authorization_code",
        ...(redirectUri ? { redirect_uri: redirectUri } : {}),
      }),
    });
    const text = await res.text();
    let payload: { error?: string; error_description?: string } = {};
    try {
      payload = JSON.parse(text) as typeof payload;
    } catch {
      /* 非 JSON 响应 */
    }
    const code = payload.error ?? "";
    if (code === "invalid_client" || res.status === 401) {
      checks.push({
        name: "应用凭据",
        ok: false,
        detail: `GitLab 拒绝了应用 ID/密钥（invalid_client）。请确认 Application ID 与 Secret 与 ${base} 上的应用一致。`,
      });
      return { ok: false, instanceUrl: base, redirectUri, checks };
    }
    if (code === "invalid_grant" || code === "invalid_request") {
      checks.push({
        name: "应用凭据",
        ok: true,
        detail: "应用 ID 与密钥已被 GitLab 接受（测试授权码被拒属预期结果）",
      });
    } else if (code === "invalid_redirect_uri" || (payload.error_description ?? "").includes("redirect")) {
      checks.push({
        name: "应用凭据",
        ok: false,
        detail: `回调地址未在 GitLab 应用中登记。请把 ${redirectUri} 添加到该应用的 Redirect URI。`,
      });
      return { ok: false, instanceUrl: base, redirectUri, checks };
    } else {
      checks.push({
        name: "应用凭据",
        ok: false,
        detail: `GitLab 返回未预期结果（HTTP ${res.status}）：${payload.error_description ?? code ?? text.slice(0, 200)}`,
      });
      return { ok: false, instanceUrl: base, redirectUri, checks };
    }
  } catch (e) {
    checks.push({
      name: "应用凭据",
      ok: false,
      detail: `调用 ${base}/oauth/token 失败：${e instanceof Error ? e.message : String(e)}`,
    });
    return { ok: false, instanceUrl: base, redirectUri, checks };
  }

  return { ok: true, instanceUrl: base, redirectUri, checks };
}
