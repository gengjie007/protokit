import { timingSafeEqual } from "node:crypto";
import { createTrace, redact } from "./trace.mjs";
import { execFile, spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { chmod, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { createServer, request } from "node:http";
import { request as httpsRequest } from "node:https";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createClient } from "@supabase/supabase-js";

const run = promisify(execFile);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const domain = process.env.RUNNER_PREVIEW_DOMAIN;
const gitlab = new URL(process.env.RUNNER_GITLAB_ORIGIN);
if (
  !domain ||
  !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]+$/.test(domain)
) {
  throw new Error("Invalid RUNNER_PREVIEW_DOMAIN");
}
if (
  gitlab.protocol !== "https:" ||
  gitlab.origin !== process.env.RUNNER_GITLAB_ORIGIN
) {
  throw new Error(
    "RUNNER_GITLAB_ORIGIN must be the HTTPS origin of the configured GitLab instance",
  );
}
const client = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (url, opts) =>
        fetch(url, { ...opts, signal: AbortSignal.timeout(8_000) }),
    },
  },
);
const configPath = process.env.RUNNER_PROJECTS_FILE;
const workDir = process.env.RUNNER_WORK_DIR;
const nodeImage = process.env.RUNNER_NODE_IMAGE || "node:22-bookworm";
const maxArchiveBytes = 3 * 1024 ** 3;
const label = "protokit.runner";
const routes = new Map();
const backend = process.env.RUNNER_BACKEND || "docker";
if (!["docker", "sandbox"].includes(backend))
  throw new Error("Invalid RUNNER_BACKEND");
const sandboxModule =
  backend === "sandbox" ? await import("./sandbox.mjs") : null;
const sandbox = sandboxModule?.createSandboxRuntime();
let lastSandboxReconcile = 0;

async function readProjects() {
  return JSON.parse(await readFile(configPath, "utf8"));
}

async function boundGitlabToken(job) {
  const origin = process.env.RUNNER_CONTROL_ORIGIN;
  const secret = process.env.RUNNER_CONTROL_SECRET;
  if (!origin || !secret) throw new Error("Runner 仓库认证服务未配置");
  const url = new URL(origin);
  if (
    url.protocol !== "https:" &&
    (url.protocol !== "http:" || url.hostname !== "127.0.0.1")
  ) {
    throw new Error("Runner 仓库认证服务需要 HTTPS 或本机回环地址");
  }
  const response = await fetch(
    new URL("/api/internal/runner/gitlab-credential", url),
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        deploymentId: job.deployment_id,
        leaseId: job.lease_id,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (!response.ok)
    throw new Error("无法获取绑定仓库的 GitLab 凭据，请检查 GitLab 授权");
  const { token } = await response.json();
  if (!token || typeof token !== "string") throw new Error("GitLab 凭据无效");
  return token;
}

async function rpc(name, args = {}) {
  const { data, error } = await client.rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}

async function docker(args, timeout = 30_000) {
  const { stdout } = await run("docker", args, {
    timeout,
    maxBuffer: 4 * 1024 ** 2,
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  });
  return stdout.trim();
}

function dockerName(id, type) {
  return `protokit-${type}-${id}`;
}

async function removeDeployment(id) {
  routes.delete(id);
  if (sandbox) return sandbox.remove(id);
  const names = [dockerName(id, "app"), dockerName(id, "build")];
  const containers = await docker([
    "ps",
    "-a",
    "--filter",
    `label=${label}=${id}`,
    "--format",
    "{{.Names}}",
  ]);
  for (const name of names) {
    if (containers.split("\n").includes(name)) await docker(["rm", "-f", name]);
  }
  const image = dockerName(id, "image");
  if (await docker(["images", "-q", image]))
    await docker(["image", "rm", image]);
}

async function resolvePort(id) {
  const port = await docker(["port", dockerName(id, "app"), "3000/tcp"]);
  const match = /^127\.0\.0\.1:(\d+)$/.exec(port);
  if (!match) throw new Error("Application is missing a loopback-only port");
  return Number(match[1]);
}

async function reconcile() {
  if (sandbox && Date.now() - lastSandboxReconcile < 15_000) return;
  if (sandbox) {
    const jobs = await rpc("retained_sandboxes");
    const ready = jobs.filter((job) => job.state === "ready");
    const states = await sandbox.reconcile(new Set(jobs.map(j => j.id)), new Set(ready.map(j => j.id)), routes);
    for (const job of ready) {
      let state = states.get(job.id);
      if (!state && job.sandbox)
        state = await sandbox.missingState(job.sandbox);
      if (state && state !== job.runtime) {
        const { error } = await client.from("deployments").update({ runtime_state: state }).eq("id", job.id);
        if (error) throw error;
      }
    }
    lastSandboxReconcile = Date.now();
    for (const { id, paths } of await rpc("pending_deployment_files")) {
      if (paths.length) {
        const { error } = await client.storage.from("prototypes").remove(paths);
        if (error) console.warn("Storage cleanup will retry", id);
      } else {
        await client.from("deployment_cleanup").delete().eq("deployment_id", id);
      }
    }
    return;
  }
  const active = new Set((await rpc("sweep_runner_jobs")).map(job => job.deployment_id));
  const containers = await docker([
    "ps",
    "-a",
    "--filter",
    `label=${label}`,
    "--format",
    `{{.Names}} {{.Label "${label}"}} {{.State}}`,
  ]);
  const images = await docker([
    "images",
    "--filter",
    `label=${label}`,
    "--format",
    "{{.Repository}}",
  ]);
  const ids = new Set(routes.keys());
  for (const image of images.split("\n")) {
    if (image.startsWith("protokit-image-"))
      ids.add(image.slice("protokit-image-".length));
  }
  for (const line of containers.split("\n")) {
    const [name, id, state] = line.split(" ");
    if (!uuid.test(id ?? "")) continue;
    ids.add(id);
    if (
      active.has(id) &&
      name === dockerName(id, "app") &&
      state === "running"
    ) {
      routes.set(id, await resolvePort(id));
    } else if (name === dockerName(id, "app")) {
      routes.delete(id);
    }
  }
  for (const id of ids) {
    if (uuid.test(id) && !active.has(id)) await removeDeployment(id);
  }
}

async function gitlabRequest(job, token, path, timeout) {
  if (job.gitlab_origin !== gitlab.origin)
    throw new Error("GitLab origin does not match Runner configuration");
  const response = await fetch(
    `${gitlab.origin}/api/v4/projects/${job.gitlab_project_id}${path}`,
    {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    },
  );
  if (!response.ok)
    throw Object.assign(
      new Error(`GitLab request failed (HTTP ${response.status})`),
      { status: response.status },
    );
  return response;
}

async function checkHead(job, token) {
  const response = await gitlabRequest(
    job,
    token,
    `/repository/branches/${encodeURIComponent(job.branch)}`,
    10_000,
  );
  const head = await response.json();
  if (head.commit?.id !== job.sha)
    throw new Error("GitLab branch has moved to another commit");
}

async function fetchArchive(job, token, path) {
  const response = await gitlabRequest(
    job,
    token,
    `/repository/archive.tar.gz?sha=${job.sha}`,
    5 * 60_000,
  );
  let bytes = 0;
  const limit = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > maxArchiveBytes)
        callback(new Error("GitLab archive exceeds 3 GiB"));
      else callback(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(response.body),
    limit,
    createWriteStream(path, { flags: "wx", mode: 0o600 }),
  );
}

async function fetchSource(job, token, directory, archive) {
  try {
    await fetchArchive(job, token, archive);
    return;
  } catch (error) {
    if (error.status !== 406) throw error;
  }

  const response = await gitlabRequest(job, token, "", 10_000);
  const project = await response.json();
  const remote = new URL(project.http_url_to_repo);
  if (
    remote.origin !== gitlab.origin ||
    remote.username ||
    remote.password ||
    remote.search ||
    remote.hash ||
    !remote.pathname.endsWith(".git")
  ) {
    throw new Error("GitLab returned an invalid repository URL");
  }

  const checkout = join(directory, "git");
  const options = {
    timeout: 5 * 60_000,
    env: {
      PATH: process.env.PATH,
      HOME: directory,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  };
  await run("git", ["init", "--bare", checkout], options);
  await run(
    "git",
    [
      "-C",
      checkout,
      "fetch",
      "--depth=1",
      "--no-tags",
      remote.href,
      job.is_preview ? job.sha : `refs/heads/${job.branch}`,
    ],
    {
      ...options,
      env: {
        ...options.env,
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "http.followRedirects",
        GIT_CONFIG_VALUE_0: "false",
        GIT_CONFIG_KEY_1: "http.extraHeader",
        GIT_CONFIG_VALUE_1: `Authorization: Basic ${Buffer.from(`oauth2:${token}`).toString("base64")}`,
      },
    },
  );
  const { stdout } = await run(
    "git",
    ["-C", checkout, "rev-parse", "FETCH_HEAD"],
    options,
  );
  if (stdout.trim() !== job.sha)
    throw new Error("GitLab branch has moved to another commit");
  await run(
    "git",
    [
      "-C",
      checkout,
      "archive",
      "--format=tar.gz",
      "--prefix=source/",
      `--output=${archive}`,
      job.sha,
    ],
    options,
  );
  if ((await stat(archive)).size > maxArchiveBytes)
    throw new Error("GitLab archive exceeds 3 GiB");
  await rm(checkout, { recursive: true, force: true });
}

function followLogs(name, trace) {
  const child = spawn("docker", ["logs", "--follow", name]);
  child.once("error", () => trace.info("容器日志不可用"));
  for (const stream of ["stdout", "stderr"]) {
    child[stream].setEncoding("utf8").on("data", data => trace.feed(stream, data));
  }
  const exited = new Promise(resolve => child.once("close", resolve));
  return async (drain = false) => {
    if (drain) await Promise.race([exited, delay(1000)]);
    child.kill();
  };
}

async function build(job, archive, trace) {
  trace.stage("install", "准备构建容器并安装依赖");
  const builder = dockerName(job.deployment_id, "build");
  const image = dockerName(job.deployment_id, "image");
  const limits = [
    "--cpus",
    "4",
    "--memory",
    "6g",
    "--pids-limit",
    "256",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--user",
    "node",
    "--init",
    "--log-opt",
    "max-size=10m",
    "--log-opt",
    "max-file=2",
    "--label",
    `${label}=${job.deployment_id}`,
  ];
  const buildProxy = process.env.RUNNER_BUILD_HTTPS_PROXY;
  const networkEnv = buildProxy
    ? ["-e", `HTTPS_PROXY=${buildProxy}`, "-e", "NODE_USE_ENV_PROXY=1"]
    : [];
  await docker([
    "create",
    ...limits,
    ...networkEnv,
    "--name",
    builder,
    "--workdir",
    "/home/node",
    "--entrypoint",
    "sh",
    nodeImage,
    "-ceu",
    [
      "mkdir app",
      "tar -xzf source.tar.gz --strip-components=1 --no-same-permissions -C app",
      "rm source.tar.gz",
      "cd app",
      "if [ -f pnpm-lock.yaml ]; then corepack pnpm install --frozen-lockfile; echo " + trace.marker + "; corepack pnpm run build; else npm ci --no-audit --no-fund; echo " + trace.marker + "; npm run build; fi",
    ].join("\n"),
  ]);
  await docker(["cp", archive, `${builder}:/home/node/source.tar.gz`], 180_000);
  await docker(["start", builder]);
  const stopLogs = followLogs(builder, trace);
  try {
    if ((await docker(["wait", builder], 15 * 60_000)) !== "0")
      throw new Error("Build failed");
  } catch {
    await docker(["stop", "-t", "3", builder]).catch(() => undefined);
    const oom = await docker(["inspect","-f","{{.State.OOMKilled}}", builder]).catch(()=>"");
    throw new Error(oom==="true" ? "构建容器内存不足（OOM）" : "构建失败，请查看构建日志");
  } finally {
    await stopLogs(true);
  }
  await docker(
    [
      "commit",
      "--change",
      `LABEL ${label}=${job.deployment_id}`,
      builder,
      image,
    ],
    180_000,
  );
  await docker(["rm", builder]);
}

function probeRoute(host, path, contentType) {
  return new Promise((resolve) => {
    const req = request(
      { host: "127.0.0.1", port: 8787, path, headers: { host } },
      (res) => {
        res.resume();
        resolve(
          res.statusCode >= 200 &&
            res.statusCode < 300 &&
            res.headers["content-type"]?.includes(contentType),
        );
      },
    );
    req.setTimeout(2_000, () => req.destroy());
    req.on("error", () => resolve(false));
    req.end();
  });
}

async function probe(id, apiPath) {
  const host = `${id}.${domain}`;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (
      (await probeRoute(host, "/", "text/html")) &&
      (await probeRoute(host, apiPath, "application/json"))
    ) {
      return;
    }
    await delay(2_000);
  }
  throw new Error("首页或 JSON API 探测失败");
}

async function deploy(job) {
  const id = job.deployment_id;
  const trace = createTrace(job, rpc);
  let stopAppLogs;
  const started = Date.now();
  const heartbeat = setInterval(async () => {
    const { error } = await client
      .from("runner_jobs")
      .update({ lease_until: new Date(Date.now() + 60_000).toISOString() })
      .eq("deployment_id", id)
      .eq("lease_id", job.lease_id)
      .eq("state", "building")
      .gt("lease_until", new Date().toISOString());
    if (error) console.error(`[${id}] could not renew build lease`);
  }, 15_000);
  let temp;
  try {
    const configs = await readProjects();
    const config = configs[job.gitlab_project_id] ?? {};
    const pilot = process.env.RUNNER_PILOT_BINDING;
    if (
      pilot &&
      pilot !== `${job.project_id}:${job.gitlab_project_id}:${job.branch}`
    ) {
      throw new Error("Repository and branch are outside the Runner pilot");
    }
    if (
      (!sandbox && !config.token) ||
      ((config.apiPath || !sandbox) &&
        !/^\/api\/[a-zA-Z0-9/_-]+$/.test(config.apiPath ?? ""))
    ) {
      throw new Error("Runner 缺少该仓库的只读凭据或 JSON API 探测路径");
    }
    const env = Object.entries(config.env ?? {});
    if (
      env.some(
        ([key, value]) =>
          !/^[A-Z_][A-Z0-9_]*$/.test(key) ||
          typeof value !== "string" ||
          /[\r\n\0]/.test(value) ||
          ["PORT", "HOST", "HOSTNAME", "NODE_ENV"].includes(key),
      )
    ) {
      throw new Error("项目运行环境变量格式无效");
    }

    const token = config.token || (await boundGitlabToken(job));
    trace.secrets.push(token, ...Object.values(config.env ?? {}), process.env.RUNNER_BUILD_HTTPS_PROXY);
    await removeDeployment(id);
    trace.stage("fetch","校验提交并拉取代码 " + job.sha.slice(0,8));
    if (!job.is_preview) await checkHead(job, token);
    temp = await mkdtemp(join(workDir, "build-"));
    const archive = join(temp, "source.tar.gz");
    await fetchSource(job, token, temp, archive);
    await chmod(archive, 0o644);
    let sandboxRoute;
    if (sandbox) {
      sandboxRoute = await sandbox.start(job, archive, config, trace);
    } else {
      await build(job, archive, trace);
      trace.stage("start","启动应用容器");
      await rm(archive);
      const envFile = join(temp, "app.env");
      await pipeline(
        Readable.from([
          env.map(([key, value]) => `${key}=${value}\n`).join(""),
        ]),
        createWriteStream(envFile, { flags: "wx", mode: 0o600 }),
      );
      await docker([
        "run",
        "-d",
        "--name",
        dockerName(id, "app"),
        "--restart",
        "unless-stopped",
        "--init",
        "--user",
        "node",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--cpus",
        "1",
        "--memory",
        "1g",
        "--pids-limit",
        "128",
        "--log-opt",
        "max-size=10m",
        "--log-opt",
        "max-file=3",
        "--label",
        `${label}=${id}`,
        "--workdir",
        "/home/node/app",
        "--publish",
        "127.0.0.1::3000",
        "--env-file",
        envFile,
        "-e",
        "PORT=3000",
        "-e",
        "HOST=0.0.0.0",
        "-e",
        "HOSTNAME=0.0.0.0",
        "-e",
        "NODE_ENV=production",
        "--entrypoint",
        "npm",
        dockerName(id, "image"),
        "start",
      ]);
      routes.set(id, await resolvePort(id));
      stopAppLogs = followLogs(dockerName(id,"app"), trace);
      trace.stage("probe","检查应用响应");
      await probe(id, config.apiPath);
    }
    trace.stage("publish","校验版本并发布");
    if (!job.is_preview) await checkHead(job, token);
    if (sandboxRoute && process.env.RUNNER_SANDBOX_DIRECT_DOMAIN) {
      const { data, error } = await client
        .from("runner_jobs")
        .update({ sandbox_id: sandboxRoute.id })
        .eq("deployment_id", id)
        .eq("lease_id", job.lease_id)
        .eq("state", "building")
        .select("deployment_id")
        .maybeSingle();
      if (error || !data)
        throw new Error("Could not record the sandbox preview for this lease");
    }
    await stopAppLogs?.();
    await trace.close();
    const activated = await rpc("finish_runner_job", {
      p_id: id,
      p_lease: job.lease_id,
      p_error: null,
    });
    if (activated && sandboxRoute) routes.set(id, sandboxRoute);
    if (activated)
      console.log(
        `[${id}] published ${job.sha} in ${Math.round((Date.now() - started) / 1000)}s`,
      );
  } catch (error) {
    // Keep error details available to operators, without persisting commands or credentials in user-facing history.
    const message =
      error instanceof Error && !("cmd" in error)
        ? redact(error.message, trace.secrets)
        : "Runner 执行失败，请联系管理员";
    await stopAppLogs?.();
    await trace.close(message);
    await rpc("finish_runner_job", {
      p_id: id,
      p_lease: job.lease_id,
      p_error: message,
    });
  } finally {
    clearInterval(heartbeat);
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}

const wakeBind = process.env.RUNNER_WAKE_BIND;
const controlSecret = process.env.RUNNER_CONTROL_SECRET;
if (sandbox && wakeBind && controlSecret) {
  const expected = Buffer.from("Bearer " + controlSecret);
  createServer(async (req, res) => {
    const supplied = Buffer.from(req.headers.authorization ?? "");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
      return res.writeHead(403).end();
    const id = /^\/wake\/([a-z0-9-]+)$/.exec(req.url)?.[1];
    if (req.method !== "POST" || !id || !Array.from(routes.values()).some((route) => route.id === id))
      return res.writeHead(404).end();
    try {
      res.writeHead(await sandbox.wake(id) ? 204 : 404).end();
    } catch (error) {
      console.warn("Sandbox wake failed", id, error.name);
      res.writeHead(503).end();
    }
  }).listen(8788, wakeBind);
}

createServer((req, res) => {
  const host = req.headers.host ?? "";
  const id = host.endsWith(`.${domain}`)
    ? host.slice(0, -(domain.length + 1))
    : "";
  const port = routes.get(id);
  if (!uuid.test(id) || !port || !req.url?.startsWith("/")) {
    res.writeHead(404).end("Preview unavailable");
    return;
  }
  const headers = {
    ...req.headers,
    "x-forwarded-host": host,
    "x-forwarded-proto": "https",
  };
  delete headers.connection;
  delete headers.upgrade;
  let upstreamRequest = request;
  let upstreamOrigin = { host: "127.0.0.1", port };
  if (sandbox) {
    headers.host = port.host;
    delete headers["x-protokit-preview"];
    if (port.secret) headers["x-protokit-preview"] = port.secret;
    upstreamRequest = httpsRequest;
    upstreamOrigin = { host: port.host, port: 443 };
  }
  const upstream = upstreamRequest(
    { ...upstreamOrigin, path: req.url, method: req.method, headers },
    (reply) => {
      if (sandbox) reply.headers["cache-control"] = "private, no-store";
      res.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(res);
    },
  );
  upstream.setTimeout(60_000, () => upstream.destroy());
  upstream.on("error", () => {
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end("Application unavailable");
  });
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
}).listen(8787, "127.0.0.1");

// systemd holds a VM-wide lock, so these can only belong to an exited worker.
for (const name of await readdir(workDir)) {
  if (/^build-[a-zA-Z0-9]{6}$/.test(name))
    await rm(join(workDir, name), { recursive: true, force: true });
}

for (;;) {
  try {
    await reconcile();
    const [job] = await rpc("claim_runner_job");
    if (job) {
      let inFlightSweep;
      const cleanup = setInterval(() => {
        inFlightSweep ??= reconcile()
          .catch(() =>
            console.error("Runner reconciliation failed during build"),
          )
          .finally(() => {
            inFlightSweep = undefined;
          });
      }, 15_000);
      try {
        await deploy(job);
      } finally {
        clearInterval(cleanup);
        await inFlightSweep;
      }
      continue;
    }
  } catch (error) {
    console.error(
      "Runner polling failed:",
      "cmd" in error ? "Docker command failed" : error.message,
    );
  }
  await delay(3_000);
}
