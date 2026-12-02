const SSO_URL = "https://login.ops.qihoo.net:4436/sec/login";
const COOKIE = "protokit_sso";
const encoder = new TextEncoder();

type LoginState = {
  kind: "login";
  state: string;
  ref: string;
  expires: number;
};
type CompleteState = { kind: "complete"; tokenHash: string; expires: number };
type FlowState = LoginState | CompleteState;
export type SsoIdentity = {
  mail: string;
  user: string;
  display: string;
  memberOf: string;
};

function siteOrigin(request: Request): string {
  const configured =
    process.env["SSO_SITE_URL"] ||
    (process.env["NODE_ENV"] === "production"
      ? process.env["PUBLIC_SITE_URL"]
      : undefined);
  const url = new URL(configured || request.url);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("SSO 回调地址必须使用 HTTP 或 HTTPS");
  }
  return url.origin;
}

async function cookieKey(): Promise<CryptoKey> {
  const secret =
    process.env["SSO_COOKIE_SECRET"] ||
    process.env["SUPABASE_SERVICE_ROLE_KEY"];
  if (!secret) throw new Error("缺少 SSO 服务端密钥");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`protokit-sso-cookie:${secret}`),
  );
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

async function seal(value: FlowState): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      await cookieKey(),
      encoder.encode(JSON.stringify(value)),
    ),
  );
  return btoa(String.fromCharCode(...iv, ...encrypted));
}

async function readState(request: Request): Promise<FlowState | null> {
  const value = request.headers
    .get("cookie")
    ?.split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
  if (!value) return null;
  try {
    const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12) },
      await cookieKey(),
      bytes.slice(12),
    );
    const state = JSON.parse(new TextDecoder().decode(plaintext)) as FlowState;
    return Number.isFinite(state.expires) && state.expires > Date.now()
      ? state
      : null;
  } catch {
    return null;
  }
}

function cookie(request: Request, value: string, maxAge: number): string {
  const secure = siteOrigin(request).startsWith("https:") ? "; Secure" : "";
  return `${COOKIE}=${value}; Path=/api/public/sso; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function redirect(
  request: Request,
  location: string,
  value = "",
  maxAge = 0,
): Response {
  return new Response(null, {
    status: 303,
    headers: {
      Location: location,
      "Set-Cookie": cookie(request, value, maxAge),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export function parseIdentity(text: string): SsoIdentity {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("SSO 凭证无效或已过期，请重新登录");
  }
  if (!data || typeof data !== "object")
    throw new Error("SSO 未返回有效用户信息");
  const value = data as Record<string, unknown>;
  if (
    typeof value["mail"] !== "string" ||
    typeof value["user"] !== "string" ||
    !value["user"].trim() ||
    typeof value["memberOf"] !== "string"
  ) {
    throw new Error("SSO 用户信息不完整");
  }
  const mail = value["mail"].trim().toLowerCase();
  // The legacy response has no domain field. Fail closed against the documented Qihoo shape.
  if (
    !/^[^\s@]+@360\.cn$/.test(mail) ||
    !/(?:^|,)\s*DC=corp\s*,\s*DC=qihoo\s*,\s*DC=net(?:\s*$|\s*[;,])/i.test(
      value["memberOf"],
    )
  ) {
    throw new Error("当前仅支持奇虎域账号，请选择奇虎用户登录");
  }
  return {
    mail,
    user: value["user"].trim(),
    display:
      typeof value["display"] === "string" ? value["display"] : value["user"],
    memberOf: value["memberOf"],
  };
}

export async function startLogin(request: Request): Promise<Response> {
  const state = crypto.randomUUID();
  const ref = new URL("/api/public/sso/callback", siteOrigin(request));
  ref.searchParams.set("state", state);
  const login = new URL(SSO_URL);
  login.searchParams.set("ref", ref.href);
  return redirect(
    request,
    login.href,
    await seal({
      kind: "login",
      state,
      ref: ref.href,
      expires: Date.now() + 15 * 60_000,
    }),
    900,
  );
}

export async function completeLogin(
  request: Request,
  issueToken: (identity: SsoIdentity) => Promise<string>,
  fetchSso: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(request.url);
  const state = await readState(request);
  if (
    state?.kind !== "login" ||
    url.searchParams.get("state") !== state.state ||
    new URL(state.ref).origin !== siteOrigin(request) ||
    !url.searchParams.get("sid")
  ) {
    return redirect(request, "/auth?sso_error=invalid_state");
  }
  try {
    const endpoint = new URL(SSO_URL);
    endpoint.searchParams.set("sid", url.searchParams.get("sid")!);
    endpoint.searchParams.set("ref", state.ref);
    const response = await fetchSso(endpoint, {
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    if (!response.ok) throw new Error("SSO 服务暂时不可用，请稍后重试");
    const identity = parseIdentity(await response.text());
    const tokenHash = await issueToken(identity);
    return redirect(
      request,
      "/auth/sso",
      await seal({
        kind: "complete",
        tokenHash,
        expires: Date.now() + 60_000,
      }),
      60,
    );
  } catch (error) {
    // Never log the upstream URL, sid, or login tokens.
    const message =
      error instanceof Error && error.message.startsWith("当前仅支持")
        ? "qihoo_only"
        : "authentication_failed";
    return redirect(request, `/auth?sso_error=${message}`);
  }
}

export async function consumeLogin(request: Request): Promise<Response> {
  if (request.headers.get("origin") !== siteOrigin(request)) {
    return new Response(null, {
      status: 403,
      headers: { "Cache-Control": "no-store" },
    });
  }
  const state = await readState(request);
  return Response.json(
    state?.kind === "complete"
      ? { tokenHash: state.tokenHash }
      : { error: "expired" },
    {
      status: state?.kind === "complete" ? 200 : 401,
      headers: {
        "Set-Cookie": cookie(request, "", 0),
        "Cache-Control": "no-store",
      },
    },
  );
}
