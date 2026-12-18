import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { decryptToken, encryptToken } from "./crypto.server";
import { currentOrigin } from "./origin.server";

/** 读取管理员在「设置」页配置的 GitLab 应用信息（失败时返回空）。 */
async function readAppConfig() {
  try {
    const { readGitlabSettings } = await import("@/lib/settings.server");
    return await readGitlabSettings();
  } catch {
    return null;
  }
}

/** GitLab 实例根地址（优先管理员配置，其次环境变量）。 */
export async function gitlabBaseUrl(): Promise<string> {
  const settings = await readAppConfig();
  const url = settings?.instanceUrl || process.env["GITLAB_INSTANCE_URL"];
  if (!url) throw new Error("尚未配置 GitLab 实例地址，请管理员在「设置」页填写");
  const parsed = new URL(url);
  return `${parsed.protocol}//${parsed.host}`;
}

export async function gitlabAppId(): Promise<string> {
  const settings = await readAppConfig();
  const id = settings?.appId || process.env["GITLAB_APP_ID"];
  if (!id) throw new Error("尚未配置 GitLab 应用 ID，请管理员在「设置」页填写");
  return id;
}

async function gitlabAppSecret(): Promise<string> {
  const settings = await readAppConfig();
  if (settings?.appSecretCiphertext) {
    return decryptToken(settings.appSecretCiphertext);
  }
  const secret = process.env["GITLAB_APP_SECRET"];
  if (!secret) throw new Error("尚未配置 GitLab 应用密钥，请管理员在「设置」页填写");
  return secret;
}


/**
 * OAuth 回调地址：优先使用管理员在「设置」里配置的单条地址，
 * 其次环境变量，最后回落到当前站点地址。
 */
export async function redirectUri(origin: string): Promise<string> {
  const { readGitlabSettings } = await import("@/lib/settings.server");
  try {
    const settings = await readGitlabSettings();
    const configured = settings.callbackUrls[0];
    if (configured) return configured;
  } catch {
    // 配置读取失败时回落到环境变量。
  }
  const override = process.env["GITLAB_REDIRECT_URI"];
  return override || `${origin.replace(/\/+$/, "")}/api/public/gitlab/callback`;
}

export async function authorizeUrl(origin: string, state: string): Promise<string> {
  const params = new URLSearchParams({
    client_id: await gitlabAppId(),
    redirect_uri: await redirectUri(origin),
    response_type: "code",
    state,
    scope: "api",
  });
  return `${await gitlabBaseUrl()}/oauth/authorize?${params.toString()}`;
}


type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  created_at?: number;
};

class GitlabTokenError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "GitlabTokenError";
  }
}

/** 针对授权码换令牌失败，生成包含回调地址排查引导的错误文案。 */
async function buildExchangeGuidance(
  error: GitlabTokenError,
  usedRedirectUri: string,
): Promise<string> {
  const { readGitlabSettings, normalizeUrl } = await import("@/lib/settings.server");
  let configured = "";
  try {
    const settings = await readGitlabSettings();
    configured = settings.callbackUrls[0] ?? "";
  } catch {
    // 读取配置失败时仍给出基础引导
  }

  const configuredPart = configured
    ? `本站管理员在「设置」页配置的回调地址：${normalizeUrl(configured)}。`
    : "本站尚未在「设置」页配置回调地址，建议先配置后再连接。";

  const hint =
    `请登录 GitLab → 头像 → Preferences → Applications（或管理员的 Applications），` +
    `编辑本应用，把 Callback URL / Redirect URI 填成与上面完全一致的地址（注意 https、域名、无结尾斜杠、不能带查询参数），保存后重新连接。`;

  if (error.code === "invalid_grant") {
    return (
      `GitLab 授权失败（invalid_grant）：最常见原因是 GitLab 应用里配置的回调地址与本站使用的不一致，或授权码已过期。` +
      `本站当前使用的 redirect_uri：${usedRedirectUri}。${configuredPart}${hint}`
    );
  }
  return (
    `GitLab 授权失败：${error.message}。` +
    `本站当前使用的 redirect_uri：${usedRedirectUri}。${configuredPart}${hint}`
  );
}

const refreshes = new Map<string, Promise<string>>();

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(`${await gitlabBaseUrl()}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_id: await gitlabAppId(),
      client_secret: await gitlabAppSecret(),
      ...body,
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    let code: string | null = null;
    try {
      const payload = JSON.parse(text) as { error?: unknown };
      code = typeof payload.error === "string" ? payload.error : null;
    } catch {
      // 非 JSON 错误响应保留原始正文，便于诊断。
    }
    throw new GitlabTokenError(`GitLab 授权失败（${res.status}）：${text}`, code);
  }
  return (await res.json()) as TokenResponse;
}

/** 用授权码换取令牌并保存连接。 */
export async function exchangeCodeAndSave(userId: string, code: string, origin: string) {
  const usedRedirectUri = await redirectUri(origin);
  let token: TokenResponse;
  try {
    token = await tokenRequest({
      code,
      grant_type: "authorization_code",
      redirect_uri: usedRedirectUri,
    });
  } catch (error) {
    if (error instanceof GitlabTokenError) {
      throw new Error(await buildExchangeGuidance(error, usedRedirectUri));
    }
    throw error;
  }

  const me = await gitlabFetch(token.access_token, "/user");
  const user = (await me.json()) as { id: number; username: string };

  const { error } = await supabaseAdmin.from("gitlab_connections").upsert(
    {
      user_id: userId,
      instance_url: await gitlabBaseUrl(),
      access_token_ciphertext: await encryptToken(token.access_token),
      refresh_token_ciphertext: token.refresh_token
        ? await encryptToken(token.refresh_token)
        : null,
      expires_at: token.expires_in
        ? new Date(Date.now() + token.expires_in * 1000).toISOString()
        : null,
      gitlab_username: user.username,
      gitlab_user_id: user.id,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );
  if (error) throw error;
}

/** 取得可用的 access token（必要时静默刷新）。 */
export async function getAccessToken(userId: string): Promise<string> {
  const activeRefresh = refreshes.get(userId);
  if (activeRefresh) return activeRefresh;

  const { data, error } = await supabaseAdmin
    .from("gitlab_connections")
    .select("access_token_ciphertext, refresh_token_ciphertext, expires_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("尚未连接 GitLab，请重新连接 GitLab");

  const expiresAt = data.expires_at ? new Date(data.expires_at).getTime() : null;
  const nearlyExpired = expiresAt !== null && expiresAt - Date.now() < 60_000;

  if (nearlyExpired && data.refresh_token_ciphertext) {
    // 并发请求可能在上面的数据库读取期间同时通过第一次检查。
    const pendingRefresh = refreshes.get(userId);
    if (pendingRefresh) return pendingRefresh;

    const staleRefreshCiphertext = data.refresh_token_ciphertext;
    const refresh = (async () => {
      try {
        const refreshToken = await decryptToken(staleRefreshCiphertext);
        const token = await tokenRequest({
          refresh_token: refreshToken,
          grant_type: "refresh_token",
          redirect_uri: await redirectUri(currentOrigin()),
        });
        const { data: updated, error: updateError } = await supabaseAdmin
          .from("gitlab_connections")
          .update({
            access_token_ciphertext: await encryptToken(token.access_token),
            refresh_token_ciphertext: token.refresh_token
              ? await encryptToken(token.refresh_token)
              : staleRefreshCiphertext,
            expires_at: token.expires_in
              ? new Date(Date.now() + token.expires_in * 1000).toISOString()
              : null,
            updated_at: new Date().toISOString(),
          })
          .eq("user_id", userId)
          .eq("refresh_token_ciphertext", staleRefreshCiphertext)
          .select("user_id")
          .maybeSingle();
        if (updateError) throw updateError;
        if (!updated) {
          const { data: latest, error: latestError } = await supabaseAdmin
            .from("gitlab_connections")
            .select("access_token_ciphertext, refresh_token_ciphertext")
            .eq("user_id", userId)
            .maybeSingle();
          if (latestError) throw latestError;
          if (latest && latest.refresh_token_ciphertext !== staleRefreshCiphertext) {
            return decryptToken(latest.access_token_ciphertext);
          }
          throw new Error("GitLab 授权更新冲突，请重试。");
        }
        return token.access_token;
      } catch (refreshError) {
        if (!(refreshError instanceof GitlabTokenError) || refreshError.code !== "invalid_grant") {
          throw refreshError;
        }

        // 另一进程可能已经轮换令牌，但尚未写回数据库；短暂等待其完成。
        for (let attempt = 0; attempt < 5; attempt++) {
          if (attempt) await new Promise((resolve) => setTimeout(resolve, attempt * 150));
          const { data: latest, error: latestError } = await supabaseAdmin
            .from("gitlab_connections")
            .select("access_token_ciphertext, refresh_token_ciphertext")
            .eq("user_id", userId)
            .maybeSingle();
          if (latestError) throw latestError;
          if (latest && latest.refresh_token_ciphertext !== staleRefreshCiphertext) {
            return decryptToken(latest.access_token_ciphertext);
          }
        }

        // 保留连接与项目绑定，避免一次刷新失败导致后续 Webhook 找不到授权。
        throw new Error("GitLab 授权已失效，请重新连接 GitLab；已绑定仓库会保留。");
      }
    })();
    refreshes.set(userId, refresh);
    try {
      return await refresh;
    } finally {
      if (refreshes.get(userId) === refresh) refreshes.delete(userId);
    }
  }

  return decryptToken(data.access_token_ciphertext);
}

class GitlabRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function gitlabFetch(
  accessToken: string,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const url = `${await gitlabBaseUrl()}/api/v4${path}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "*/*",
      "User-Agent": "prototype-host/1.0",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    throw new GitlabRequestError(res.status, `GitLab 接口失败（${res.status}）：${url} ${(await res.text()).slice(0, 300)}`);
  }
  return res;
}

export type GitlabProject = {
  id: number;
  path_with_namespace: string;
  default_branch: string | null;
  web_url: string;
};

export async function listGitlabProjects(accessToken: string, search: string, page = 1, limit = 50) {
  const params = new URLSearchParams({
    membership: "true",
    per_page: String(limit),
    page: String(page),
    order_by: "last_activity_at",
    simple: "true",
  });
  if (search) params.set("search", search);
  const res = await gitlabFetch(accessToken, `/projects?${params.toString()}`);
  return (await res.json()) as GitlabProject[];
}

export class InvalidBranchError extends Error {
  constructor() {
    super("GitLab 分支不存在或不可访问，请使用仓库中的实际分支名，不能使用提交 SHA 或标签");
  }
}

export async function requireBranch(token: string, projectId: number, branch: string) {
  if (!branch || branch === "." || branch === "..") throw new InvalidBranchError();
  // The commits endpoint also resolves tags and SHA values. Runner requires a named branch.
  try {
    const response = await gitlabFetch(
      token,
      `/projects/${projectId}/repository/branches/${encodeURIComponent(branch)}`,
    );
    const data = await response.json();
    if (data.name !== branch || !data.commit?.id) throw new InvalidBranchError();
  } catch (error) {
    if (error instanceof GitlabRequestError && error.status === 404) throw new InvalidBranchError();
    throw error;
  }
}

export async function listBranches(accessToken: string, projectId: number, page = 1, limit = 100) {
  const res = await gitlabFetch(
    accessToken,
    `/projects/${projectId}/repository/branches?per_page=${limit}&page=${page}`,
  );
  const branches = (await res.json()) as { name: string }[];
  return branches.map((b) => b.name);
}

export async function ensureWebhook(
  accessToken: string,
  projectId: number,
  origin: string,
  secret: string,
  existingHookId: number | null,
): Promise<number> {
  const body = JSON.stringify({
    url: `${origin.replace(/\/+$/, "")}/api/public/webhooks/gitlab`,
    push_events: true,
    pipeline_events: false,
    merge_requests_events: false,

    token: secret,
    enable_ssl_verification: true,
  });
  const headers = { "content-type": "application/json" };

  if (existingHookId) {
    try {
      const res = await gitlabFetch(accessToken, `/projects/${projectId}/hooks/${existingHookId}`, {
        method: "PUT",
        headers,
        body,
      });
      const hook = (await res.json()) as { id: number };
      return hook.id;
    } catch {
      // 钩子可能已被删除，继续走新建流程
    }
  }

  const res = await gitlabFetch(accessToken, `/projects/${projectId}/hooks`, {
    method: "POST",
    headers,
    body,
  });
  const hook = (await res.json()) as { id: number };
  return hook.id;
}

/** 删除项目钩子；钩子已不存在（404）视为成功。 */
export async function deleteWebhook(
  accessToken: string,
  projectId: number,
  hookId: number,
): Promise<void> {
  try {
    await gitlabFetch(accessToken, `/projects/${projectId}/hooks/${hookId}`, {
      method: "DELETE",
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes("404")) return;
    throw error;
  }
}

export async function downloadArchive(
  accessToken: string,
  projectId: number,
  ref: string,
): Promise<ArrayBuffer> {
  const sha = encodeURIComponent(ref);
  const res = await gitlabFetch(
    accessToken,
    `/projects/${projectId}/repository/archive.zip?sha=${sha}`,
  );
  return await res.arrayBuffer();
}

/** 列出分支上的全部文件路径（不含目录）。 */
export async function listTreeFiles(
  accessToken: string,
  projectId: number,
  ref: string,
  dir: string,
): Promise<string[]> {
  const paths: string[] = [];
  let page = 1;
  for (;;) {
    const params = new URLSearchParams({
      ref,
      recursive: "true",
      per_page: "100",
      page: String(page),
      pagination: "keyset",
    });
    params.delete("pagination");
    if (dir && dir !== ".") params.set("path", dir);
    const res = await gitlabFetch(
      accessToken,
      `/projects/${projectId}/repository/tree?${params.toString()}`,
    );
    const items = (await res.json()) as { type: string; path: string }[];
    for (const item of items) if (item.type === "blob") paths.push(item.path);
    const next = res.headers.get("x-next-page");
    if (!next) break;
    page = Number(next);
    if (!Number.isFinite(page) || page <= 0 || page > 50) break;
  }
  return paths;
}

/** 下载单个文件原始内容。 */
export async function fetchRawFile(
  accessToken: string,
  projectId: number,
  ref: string,
  path: string,
): Promise<Uint8Array> {
  const res = await gitlabFetch(
    accessToken,
    `/projects/${projectId}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(ref)}`,
  );
  return new Uint8Array(await res.arrayBuffer());
}

export async function latestCommit(accessToken: string, projectId: number, ref: string) {
  const res = await gitlabFetch(
    accessToken,
    `/projects/${projectId}/repository/commits/${encodeURIComponent(ref)}`,
  );
  return (await res.json()) as { id: string; title: string; author_name: string };
}

/** 判断分支上是否存在某个文件（用于检测 .gitlab-ci.yml）。 */
export async function fileExists(
  accessToken: string,
  projectId: number,
  ref: string,
  path: string,
): Promise<boolean> {
  try {
    await gitlabFetch(
      accessToken,
      `/projects/${projectId}/repository/files/${encodeURIComponent(path)}?ref=${encodeURIComponent(ref)}`,
    );
    return true;
  } catch {
    return false;
  }
}

export type PipelineRef = { id: number; web_url: string; status: string };

/** 手动触发一条流水线。 */
export async function createPipeline(
  accessToken: string,
  projectId: number,
  ref: string,
): Promise<PipelineRef> {
  const res = await gitlabFetch(
    accessToken,
    `/projects/${projectId}/pipeline?ref=${encodeURIComponent(ref)}`,
    { method: "POST" },
  );
  return (await res.json()) as PipelineRef;
}

export type PipelineJob = {
  id: number;
  name: string;
  status: string;
  artifacts_file?: { filename: string; size: number } | null;
};

export async function listPipelineJobs(
  accessToken: string,
  projectId: number,
  pipelineId: number,
): Promise<PipelineJob[]> {
  const res = await gitlabFetch(
    accessToken,
    `/projects/${projectId}/pipelines/${pipelineId}/jobs?per_page=100&include_retried=false`,
  );
  return (await res.json()) as PipelineJob[];
}

/** 下载某个 job 的构建产物压缩包。 */
export async function downloadJobArtifacts(
  accessToken: string,
  projectId: number,
  jobId: number,
): Promise<ArrayBuffer> {
  const res = await gitlabFetch(accessToken, `/projects/${projectId}/jobs/${jobId}/artifacts`);
  return await res.arrayBuffer();
}

export async function resolveRepo(token: string, repo: string): Promise<GitlabProject> {
  const response = await gitlabFetch(token, `/projects/${encodeURIComponent(repo)}`);
  return response.json();
}
