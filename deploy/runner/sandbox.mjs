import { createHash, createHmac } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { failureSummary } from "./sandbox-errors.mjs";
import { Sandbox, SandboxNotFoundError } from "e2b";

export const sandboxLifetimeMs = 365 * 24 * 60 * 60_000;
const renewWindowMs = 24 * 60 * 60_000;
const maxArchiveBytes = 100 * 1024 ** 2;
const appPort = "3001";
// The sandbox mounts /tmp as tmpfs. Keep the project and Node runtime on disk.
const sourceDir = "/var/tmp/protokit-source";
const nodePath = "export PATH=/var/tmp/protokit-node/bin:$PATH; ";
const nodeArchiveSha256 =
  "d60acfe00a2932254bb0ad20e01b0d74397a0875595de719654b214f4b03f307";
const nodeVersionCheck =
  "node -e 'process.exit(+process.versions.node.split(\".\")[0] === 22 ? 0 : 1)'";
const digest = (value) => createHash("sha256").update(value).digest();

export function createSandboxRuntime() {
  const {
    RUNNER_SANDBOX_NAMESPACE: namespace,
    RUNNER_SANDBOX_TEMPLATE: template,
    RUNNER_SANDBOX_PREVIEW_SECRET: masterSecret,
    E2B_DOMAIN: domain,
    E2B_API_KEY: apiKey,
  } = process.env;
  if (
    !namespace ||
    !template ||
    !apiKey ||
    !domain ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain)
  ) {
    throw new Error("Incomplete sandbox Runner configuration");
  }
  const direct = process.env.RUNNER_SANDBOX_DIRECT_DOMAIN;
  if (direct && direct !== domain)
    throw new Error("Direct preview domain must match E2B_DOMAIN");
  const api = { apiKey, domain };
  const gateSecret = (id) =>
    createHmac("sha256", masterSecret).update(id).digest("hex");
  const owned = (info) => info.metadata?.protokitNamespace === namespace;

  async function* instances() {
    const pages = Sandbox.list({
      ...api,
      query: {
        metadata: { protokitNamespace: namespace },
        state: ["running", "paused"],
      },
    });
    while (pages.hasNext) {
      for (const info of await pages.nextItems()) {
        if (owned(info)) yield info;
      }
    }
  }

  function route(info) {
    if (!/^[a-z0-9-]+$/.test(info.sandboxId))
      throw new Error("Invalid sandbox ID");
    return {
      id: info.sandboxId,
      host: `3000-${info.sandboxId}.${domain}`,
      secret: masterSecret ? gateSecret(info.sandboxId) : undefined,
    };
  }

  async function start(job, archive, config, trace) {
    trace?.stage("sandbox","创建沙箱并准备运行环境");
    if ((await stat(archive)).size > maxArchiveBytes)
      throw new Error("Sandbox source archive exceeds 100 MiB");

    const sb = await Sandbox.create(template, {
      ...api,
      timeoutMs: sandboxLifetimeMs,
      lifecycle: { onTimeout: "pause", autoResume: true },
      secure: true,
      metadata: {
        protokitNamespace: namespace,
        deploymentId: job.deployment_id,
        commit: job.sha,
        gitlabProjectId: String(job.gitlab_project_id),
      },
    });
    const payload = await readFile(archive);
    await sb.files.write(
      "/var/tmp/protokit-source.tar.gz",
      payload.buffer.slice(
        payload.byteOffset,
        payload.byteOffset + payload.byteLength,
      ),
    );
    await sb.files.write(
      "/tmp/protokit-sandbox-gate.mjs",
      await readFile(new URL("./sandbox-gate.mjs", import.meta.url), "utf8"),
    );
    await sb.files.write(
      "/tmp/protokit-sandbox-app-listen.cjs",
      await readFile(
        new URL("./sandbox-app-listen.cjs", import.meta.url),
        "utf8",
      ),
    );
    await sb.commands.run(
      "mkdir -p /var/tmp/protokit-source && tar -xzf /var/tmp/protokit-source.tar.gz --strip-components=1 -C /var/tmp/protokit-source && unlink /var/tmp/protokit-source.tar.gz",
      { timeoutMs: 120_000 },
    );
    try {
      await sb.commands.run(nodeVersionCheck, { timeoutMs: 10_000 });
    } catch {
      const runtimeArchive = process.env.RUNNER_SANDBOX_NODE_ARCHIVE;
      if (
        !runtimeArchive ||
        (await stat(runtimeArchive)).size > 40 * 1024 ** 2
      ) {
        throw new Error(
          "沙箱模板需要 Node.js 22，或配置已校验的 Node.js 22 运行时归档",
        );
      }
      const node = await readFile(runtimeArchive);
      if (digest(node).toString("hex") !== nodeArchiveSha256)
        throw new Error("Node.js runtime archive checksum mismatch");
      await sb.files.write(
        "/var/tmp/protokit-node.tar.xz",
        node.buffer.slice(node.byteOffset, node.byteOffset + node.byteLength),
      );
      await sb.commands.run(
        'test "$(uname -m)" = x86_64 && mkdir -p /var/tmp/protokit-node && ' +
          "tar -xJf /var/tmp/protokit-node.tar.xz --strip-components=1 -C /var/tmp/protokit-node && unlink /var/tmp/protokit-node.tar.xz",
        { timeoutMs: 90_000 },
      );
      await sb.commands.run(nodePath + nodeVersionCheck, { timeoutMs: 10_000 });
    }
    const projectType = await sb.commands.run(
      'if [ -f package.json ]; then printf node; else printf static; fi',
      { cwd: sourceDir, timeoutMs: 10_000 },
    );
    const isStatic = projectType.stdout.trim() === "static";
    let nextExport = false;
    const streams = {
      onStdout: (data) => trace?.feed("out",data),
      onStderr: (data) => trace?.feed("err",data),
    };
    if (!isStatic) {
      trace?.stage("install","安装项目依赖");
      const boundary = trace ? "printf '\\n" + trace.marker + "\\n' && " : "";
      try {
        await sb.commands.run(
          nodePath +
            "if [ -f pnpm-lock.yaml ]; then mkdir -p /var/tmp/protokit-node/bin && " +
            "corepack enable --install-directory /var/tmp/protokit-node/bin pnpm && pnpm install --frozen-lockfile && " + boundary + "pnpm run build; " +
            "elif [ -f package-lock.json ] || [ -f npm-shrinkwrap.json ]; then npm ci --no-audit --no-fund && " + boundary + "npm run build; " +
            "else npm install --no-audit --no-fund && " + boundary + "npm run build; fi",
          {
            cwd: sourceDir,
            timeoutMs: 15 * 60_000,
            ...streams,
          },
        );
      } catch (error) {
        const stage = Number.isInteger(error.exitCode) ? `沙箱构建失败（退出码 ${error.exitCode}）` : "沙箱构建失败";
        throw new Error(failureSummary(stage, error));
      }
      const output = await sb.commands.run(
        "if [ -f .next/export-detail.json ] && [ ! -L out ] && [ -f out/index.html ] && [ -d out/_next ]; then " +
          `node -e 'const detail = require("./.next/export-detail.json"); if (detail.success && detail.outDirectory === process.cwd() + "/out" && require("./package.json").scripts?.start === "next start") console.log("export")'; fi`,
        { cwd: sourceDir, timeoutMs: 10_000 },
      );
      nextExport = output.stdout.trim() === "export";
    }

    trace?.stage("start","准备并启动应用");
    const serveStatic = isStatic || nextExport;
    const appDir = nextExport ? sourceDir + "/out" : sourceDir;
    if (serveStatic) {
      if (config.apiPath) throw new Error("静态仓库无法提供配置的 API");
      await sb.files.write(
        "/tmp/protokit-sandbox-static.mjs",
        await readFile(new URL("./sandbox-static.mjs", import.meta.url), "utf8"),
      );
      const entry = await sb.commands.run(nodePath + "node /tmp/protokit-sandbox-static.mjs --check", {
        cwd: appDir,
        timeoutMs: 10_000,
      });
      if (!entry.stdout.trim())
        throw new Error("静态仓库需要根目录下的 index.html 或唯一的 HTML 文件");
    }

    const startCommand = nodePath + (serveStatic
      ? "exec node /tmp/protokit-sandbox-static.mjs" + (nextExport ? " --next-export" : "")
      : 'if node -e \'process.exit(require("./package.json").scripts?.start === "next start" ? 0 : 1)\'; ' +
      `then exec npm start -- --hostname 127.0.0.1 --port ${appPort}; else exec npm start; fi`);
    const app = await sb.commands.run(startCommand, {
      cwd: appDir,
      ...streams,
      background: true,
      timeoutMs: 0,
      envs: {
        ...(serveStatic ? {} : config.env),
        PORT: appPort,
        DEPLOY_RUN_PORT: appPort,
        HOST: "127.0.0.1",
        HOSTNAME: "127.0.0.1",
        NODE_ENV: "production",
        NODE_OPTIONS: "--require=/tmp/protokit-sandbox-app-listen.cjs",
      },
    });
    await sb.commands.run(nodePath + "node /tmp/protokit-sandbox-gate.mjs", {
      background: true,
      timeoutMs: 0,
    });

    const upstream = route({
      sandboxId: sb.sandboxId,
      metadata: { gitlabProjectId: String(job.gitlab_project_id) },
    });
    let startupError;
    void app.wait().then(
      (result) => {
        startupError = failureSummary(`沙箱应用提前退出（退出码 ${result.exitCode}）`, result);
      },
      (error) => {
        if (Number.isInteger(error.exitCode))
          startupError = failureSummary(`沙箱应用启动失败（退出码 ${error.exitCode}）`, error);
      },
    );
    let failure;
    trace?.stage("probe","检查端口隔离、首页和 API");
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (startupError) { trace?.stage("start","应用在探测期间退出"); throw new Error(startupError); }
      failure = await verifyUpstream(upstream, config.apiPath);
      if (startupError) { trace?.stage("start","应用在探测期间退出"); throw new Error(startupError); }
      if (!failure) {
        trace?.info("应用响应正常，端口隔离与页面检查通过");
        return upstream;
      }
      trace?.info(failure);
      if (attempt < 29) await delay(2000);
    }
    throw new Error(failureSummary(failure, app));
  }

  async function verifyUpstream(upstream, apiPath) {
    const origin = `https://${upstream.host}`;
    const endpoints = [
      [origin.replace("https://3000-", `https://${appPort}-`) + (apiPath || "/"), "沙箱应用端口隔离", null],
      [origin + "/", "沙箱首页", "text/html"],
    ];
    if (apiPath) endpoints.push([origin + apiPath, "沙箱 API", "application/json"]);
    for (const [url, label, format] of endpoints) {
      try {
        const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(3500) });
        await res.body?.cancel();
        if (format === null ? ![403, 404, 502, 503].includes(res.status) : !res.ok)
          return `${label}探测失败（HTTP ${res.status}）`;
        if (format && !res.headers.get("content-type")?.includes(format))
          return `${label}探测失败（预期 ${format}）`;
      } catch {
        return `${label}探测失败（连接异常或超时）`;
      }
    }
  }

  return {
    start,
    async wake(id) {
      const info = await Sandbox.getInfo(id, { ...api, requestTimeoutMs: 2500 });
      if (!owned(info)) return false;
      if (info.state === "paused")
        await Sandbox.connect(id, { ...api, timeoutMs: sandboxLifetimeMs, requestTimeoutMs: 20_000 });
      return true;
    },
    async missingState(id) {
      try {
        await Sandbox.getInfo(id, { ...api, requestTimeoutMs: 2500 });
        return "unavailable";
      } catch (error) {
        return error instanceof SandboxNotFoundError ? "missing" : "unavailable";
      }
    },
    async remove(deploymentId) {
      for await (const info of instances()) {
        if (info.metadata.deploymentId === deploymentId)
          await Sandbox.kill(info.sandboxId, api);
      }
    },
    async reconcile(active, ready, routes) {
      for (const id of routes.keys()) if (!active.has(id)) routes.delete(id);
      const seen = new Map();
      for await (const info of instances()) {
        const id = info.metadata.deploymentId;
        if (!id) continue;
        seen.set(id, info.state);
        if (!active.has(id)) {
          await Sandbox.kill(info.sandboxId, api);
        } else if (
          ready.has(id) &&
          ["running", "paused"].includes(info.state)
        ) {
          if (info.state === "running" && new Date(info.endAt).getTime() - Date.now() < renewWindowMs) {
            await Sandbox.setTimeout(info.sandboxId, sandboxLifetimeMs, api);
          }
          routes.set(id, route(info));
        }
      }
      for (const id of routes.keys())
        if (ready.has(id) && !seen.has(id)) routes.delete(id);
      return seen;
    },
  };
}
