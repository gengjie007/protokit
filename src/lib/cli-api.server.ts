import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { z } from "zod";
import { db, digest } from "./cli-token.server";
import * as git from "./gitlab/actions.server";
import {
  InvalidBranchError,
  getAccessToken,
  listBranches,
  listGitlabProjects,
  resolveRepo,
} from "./gitlab/api.server";
import { publishArchive, changeDeployment } from "./gitlab/deploy.server";
import { extractArchive, MAX_ARCHIVE_BYTES } from "./archive";
import { currentOrigin } from "./gitlab/origin.server";

class Fault extends Error {
  constructor(
    public status: number,
    msg: string,
  ) {
    super(msg);
  }
}
function fail(status: number, msg: string): never {
  throw new Fault(status, msg);
}
function result<T extends { data: unknown; error: { code?: string } | null }>({
  data,
  error,
}: T): NonNullable<T["data"]> {
  if (error?.code === "23505") fail(409, "记录已存在");
  if (error) fail(500, "数据库操作失败");
  return (data ?? fail(404, "资源不存在或不可访问")) as NonNullable<T["data"]>;
}
const respond = (status: number, data: unknown) =>
  Response.json(
    status < 400
      ? { ok: true, data }
      : { ok: false, error: { code: status, message: data } },
    { status, headers: { "cache-control": "no-store" } },
  );
const projectFields =
  "id,name,slug,site_type,source,current_deployment_id,gitlab_project_id,gitlab_path,gitlab_branch,created_at,updated_at";
const depFields =
  "id,project_id,version,status,source,source_repo,source_branch,repo_path,commit_sha,commit_message,triggered_by,created_at,started_at,finished_at,error_message,file_count,total_size,runtime_state,redeployed_from,logs_truncated";
const repoName = z
  .string()
  .min(1)
  .max(300)
  .refine((value) =>
    value.split("/").every((part) => part && part !== "." && part !== ".."),
  );
const uuid = z.string().uuid();
const name = z.string().trim().min(1).max(100);
type Token = {
  id: string;
  user_id: string;
  projects: string[] | null;
  scopes: string[];
  expires_at: string;
};
export async function handle(req: Request) {
  let audit: string | undefined;
  try {
    const raw = req.headers
      .get("authorization")
      ?.match(/^Bearer (pkt_[a-f0-9]{64})$/i)?.[1];
    if (!raw) fail(401, "请配置 PROTOKIT_TOKEN");
    const sql = db();
    const { data: t, error } = await sql
      .from("cli_tokens")
      .select("id,user_id,scopes,projects,expires_at")
      .eq("digest", digest(raw))
      .is("revoked_at", null)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle<Token>();
    if (error) fail(500, "令牌服务不可用");
    if (!t) fail(401, "令牌已失效");
    const url = new URL(req.url);
    const op = req.method + " " + url.pathname;
    const key =
      req.method === "POST" &&
      /\/(bind|switch|sync|redeploy|promote|deployments)$/.test(url.pathname)
        ? req.headers.get("idempotency-key")
        : null;
    if (key !== null && !/^[\w.-]{1,128}$/.test(key)) fail(400, "幂等标识无效");
    const upload =
      req.method === "POST" &&
      /^\/api\/v1\/projects\/[^/]+\/deployments$/.test(url.pathname);
    const max = upload ? MAX_ARCHIVE_BYTES : 16384;
    if (Number(req.headers.get("content-length")) > max) fail(413, "请求过大");
    const chunks: Uint8Array[] = [];
    let length = 0;
    const reader = req.body?.getReader();
    while (reader) {
      const item = await reader.read();
      if (item.done) break;
      length += item.value.length;
      if (length > max) {
        await reader.cancel();
        fail(413, "请求过大");
      }
      chunks.push(item.value);
    }
    const bytes = Buffer.concat(chunks);
    const fingerprint = key
      ? digest(op + digest(bytes) + req.headers.get("x-archive-name"))
      : null;
    const entry = await sql
      .from("cli_audit")
      .insert({ token_id: t.id, operation: op, request_key: key, fingerprint })
      .select("id")
      .single();
    if (key && entry.error?.code === "23505") {
      const prior = result(
        await sql
          .from("cli_audit")
          .select("fingerprint,status,result")
          .eq("token_id", t.id)
          .eq("request_key", key)
          .single<{ fingerprint: string; status: number; result: unknown }>(),
      );
      if (prior.fingerprint !== fingerprint || prior.status !== 200)
        fail(409, "请求已提交，请先检查部署记录");
      return respond(200, prior.result);
    }
    audit = result(entry).id;
    await sql
      .from("cli_tokens")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", t.id);
    const data = await dispatch(
      req,
      url,
      t,
      upload ? {} : bytes.length ? JSON.parse(bytes.toString()) : {},
      bytes,
    );
    result(
      await sql
        .from("cli_audit")
        .update({ status: 200, result: key ? data : null })
        .eq("id", audit)
        .select("id")
        .single(),
    );
    return respond(200, data);
  } catch (e) {
    const gitError =
      e instanceof Error &&
      (e.message.startsWith("尚未连接 GitLab") ||
        e.message.startsWith("GitLab 接口失败"));
    const fault =
      e instanceof InvalidBranchError
        ? new Fault(400, e.message)
        : gitError
          ? new Fault(409, "请检查 GitLab 授权、仓库、分支和 Webhook 权限")
          : e instanceof Fault
            ? e
            : e instanceof z.ZodError || e instanceof SyntaxError
              ? new Fault(400, "请检查参数格式")
              : new Fault(
                  500,
                  "操作失败，请检查项目状态、GitLab 授权和部署记录",
                );
    if (audit)
      await db()
        .from("cli_audit")
        .update({ status: fault.status })
        .eq("id", audit)
        .then(undefined, () => {});
    return respond(fault.status, fault.message);
  }
}
async function dispatch(
  req: Request,
  url: URL,
  t: Token,
  body: {
    name?: unknown;
    type?: unknown;
    slug?: unknown;
    branch?: unknown;
    repo?: unknown;
    expected?: unknown;
  },
  bytes: Buffer,
) {
  const sql = supabaseAdmin,
    uid = t.user_id,
    m = req.method,
    q = url.searchParams;
  const parts = url.pathname
    .slice("/api/v1/".length)
    .split("/")
    .map(decodeURIComponent);
  const [group, id, resource, ref = "", action] = parts;
  const route = m + " " + parts.join("/");
  const need = (scope: string, account = false) => {
    if (!t.scopes.includes(scope) || (account && t.projects))
      fail(403, "令牌权限或项目范围不足：" + scope);
  };
  need("read");
  const page = z.coerce
    .number()
    .int()
    .positive()
    .max(100000)
    .parse(q.get("page") ?? 1);
  const limit = z.coerce
    .number()
    .int()
    .positive()
    .max(100)
    .parse(q.get("limit") ?? 50);
  const start = (page - 1) * limit;
  if (route === "GET me")
    return {
      userId: uid,
      scopes: t.scopes,
      projects: t.projects,
      expiresAt: t.expires_at,
    };
  if (group === "gitlab") {
    need("read", true);
    if (route === "GET gitlab/status") return git.readStatus(uid);
    if (route === "POST gitlab/connect") {
      need("manage");
      return git.buildAuthorizeUrl(uid);
    }
    if (route === "POST gitlab/disconnect") {
      need("manage");
      return git.removeConnection(uid);
    }
    if (route === "GET gitlab/repos")
      return (
        await listGitlabProjects(
          await getAccessToken(uid),
          q.get("search") || "",
          page,
          limit,
        )
      ).map((p) => ({
        id: p.id,
        path: p.path_with_namespace,
        defaultBranch: p.default_branch,
      }));
    if (route === "GET gitlab/branches") {
      const token = await getAccessToken(uid);
      return listBranches(
        token,
        (await resolveRepo(token, repoName.parse(q.get("repo")))).id,
        page,
        limit,
      );
    }
  }
  if (group !== "projects" || parts.length > 5) fail(404, "接口不存在");
  let projects = sql.from("projects").select(projectFields).eq("user_id", uid);
  if (t.projects) projects = projects.in("id", t.projects);
  const origin = currentOrigin();
  const withUrl = (p: { slug: string }) => ({
    ...p,
    url: origin + "/p/" + p.slug + "/",
  });
  if (route === "GET projects")
    return result(
      await projects.order("id").range(start, start + limit - 1),
    ).map(withUrl);
  if (route === "POST projects") {
    need("manage", true);
    const slug = z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
      .parse(body.slug ?? "app-" + crypto.randomUUID().slice(0, 8));
    return withUrl(
      result(
        await sql
          .from("projects")
          .insert({
            user_id: uid,
            name: name.parse(body.name),
            slug,
            site_type: z.enum(["static", "fullstack"]).parse(body.type),
          })
          .select(projectFields)
          .single(),
      ),
    );
  }
  if (!id) fail(404, "项目不存在");
  const p = result(
    await projects
      .eq(uuid.safeParse(id).success ? "id" : "slug", id)
      .maybeSingle(),
  );
  if (parts.length === 2) {
    if (m === "GET") {
      const current = p.current_deployment_id
        ? result(
            await sql
              .from("deployments")
              .select(depFields)
              .eq("project_id", p.id)
              .eq("user_id", uid)
              .eq("id", p.current_deployment_id)
              .maybeSingle(),
          )
        : null;
      return { ...withUrl(p), current };
    }
    if (m === "PATCH") {
      need("manage");
      return result(
        await sql
          .from("projects")
          .update({ name: name.parse(body.name) })
          .eq("user_id", uid)
          .eq("id", p.id)
          .select(projectFields)
          .single(),
      );
    }
    if (m === "DELETE") {
      need("delete");
      await git.cleanupProjectBinding(uid, p.id).catch(() => {});
      return result(
        await sql
          .from("projects")
          .delete()
          .eq("user_id", uid)
          .eq("id", p.id)
          .select("id")
          .single(),
      );
    }
  }
  if (resource === "repository" && parts.length <= 4) {
    if (m === "GET" && !ref)
      return {
        repo: p.gitlab_path,
        branch: p.gitlab_branch,
        id: p.gitlab_project_id,
      };
    if (m !== "POST") fail(404, "接口不存在");
    if (ref === "sync") {
      if (!p.gitlab_project_id) fail(409, "请先绑定 GitLab 仓库");
      need("publish");
      return git.syncProject(uid, p.id);
    }
    need("manage");
    if (ref === "unbind") return git.unlinkProject(uid, p.id);
    if (ref === "bind" || ref === "switch") {
      need("publish");
      if (p.site_type === "static" && p.source !== "gitlab")
        fail(409, "静态项目请上传构建产物");
      if (Boolean(p.gitlab_project_id) !== (ref === "switch"))
        fail(409, "请检查绑定状态，已绑定时使用 switch");
      const repo = await resolveRepo(
        await getAccessToken(uid),
        repoName.parse(body.repo),
      );
      return git.linkProject(uid, {
        projectId: p.id,
        gitlabProjectId: repo.id,
        gitlabPath: repo.path_with_namespace,
        branch: z.string().min(1).max(200).parse(body.branch),
      });
    }
  }
  if (resource !== "deployments") fail(404, "接口不存在");
  const deps = sql
    .from("deployments")
    .select(depFields)
    .eq("project_id", p.id)
    .eq("user_id", uid);
  if (!ref && parts.length === 3) {
    if (m === "GET")
      return result(
        await deps
          .order("version", { ascending: false })
          .range(start, start + limit - 1),
      );
    if (m === "POST") {
      need("publish");
      if (p.site_type !== "static" || p.source === "gitlab")
        fail(409, "仅可上传到静态文件项目");
      const file = new File(
        [new Uint8Array(bytes)],
        decodeURIComponent(req.headers.get("x-archive-name") || "site.zip"),
      );
      const files = await extractArchive(file).catch(() =>
        fail(400, "压缩包无效，请检查 HTML 入口与大小限制"),
      );
      return publishArchive({ ...p, user_id: uid }, files).catch(() =>
        fail(422, "发布失败，请查询部署记录"),
      );
    }
  }
  const version = /^v?\d+$/.test(ref);
  const d = result(
    await deps
      .eq(
        version ? "version" : "id",
        version
          ? Number(ref.replace("v", ""))
          : ref === "current"
            ? (p.current_deployment_id ?? fail(404, "尚无生产版本"))
            : uuid.parse(ref),
      )
      .maybeSingle(),
  );
  if (m === "GET") {
    if (action === "logs")
      return {
        status: d.status,
        truncated: d.logs_truncated,
        logs: result(
          await db()
            .from("deployment_logs")
            .select("seq,step,at,level,message")
            .eq("deployment_id", d.id)
            .gt(
              "seq",
              z.coerce
                .number()
                .int()
                .nonnegative()
                .parse(q.get("after") ?? 0),
            )
            .order("seq")
            .limit(500),
        ),
      };
    if (!action)
      return {
        ...d,
        current: p.current_deployment_id === d.id,
        url:
          d.status === "ready" && d.runtime_state !== "missing"
            ? origin + "/v/" + p.slug + "/" + d.id + "/"
            : null,
        stages: result(
          await db()
            .from("deployment_stages")
            .select("*")
            .eq("deployment_id", d.id)
            .order("position"),
        ),
      };
  }
  if (m === "POST" && action) {
    const op = z.enum(["delete", "promote", "redeploy"]).parse(action);
    need(op === "delete" ? "delete" : "publish");
    const expected = uuid.nullable().parse(body.expected);
    if (expected !== p.current_deployment_id) fail(409, "生产版本已变化");
    return changeDeployment(uid, {
      projectId: p.id,
      deploymentId: d.id,
      action: op,
      expected,
    }).catch(() => fail(409, "操作失败，请检查当前版本、保留窗口和部署状态"));
  }
  fail(404, "接口不存在");
}
