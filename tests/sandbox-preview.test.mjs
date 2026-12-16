import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CommandExitError, Sandbox } from "e2b";
import { createSandboxRuntime, sandboxLifetimeMs } from "../deploy/runner/sandbox.mjs";

test("sandbox lifetime defaults to 365 days in SDK milliseconds", () => {
  assert.equal(sandboxLifetimeMs, 31_536_000_000);
});

test("sandbox sends autoPause and autoResume by default, passes the managed port and probes the preview", async (t) => {
  for (const [key, value] of Object.entries({
    RUNNER_SANDBOX_NAMESPACE: "test",
    RUNNER_SANDBOX_TEMPLATE: "test",
    E2B_DOMAIN: "sandbox.example",
    E2B_API_KEY: "test",
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }

  let exported = false;
  let failedStage;
  const writes = [];
  const commands = [];
  let startCommand;
  let buildCommand;
  let appEnv;
  let createPayload;
  const create = Sandbox.create.bind(Sandbox);
  t.mock.method(Sandbox, "create", async (template, options) => {
    await create(template, options);
    return {
      sandboxId: "test",
      files: { write: async (path) => writes.push(path) },
      commands: {
        async run(_command, options) {
          if (failedStage === "build" && _command.includes("pnpm-lock.yaml"))
            throw new CommandExitError({ exitCode: 1, stdout: "src/view.ts:8:4 - error TS2322: not assignable to type", stderr: "token=secret" });
          if (failedStage === "start" && options.envs)
            return { wait: async () => { throw new CommandExitError({ exitCode: 1, stderr: "Error: listen EADDRINUSE", stdout: "" }); } };
          if (exported && _command.includes(".next/export-detail.json")) return { stdout: "export\n" };
          commands.push({ command: _command, cwd: options.cwd });
          if (_command.includes("pnpm-lock.yaml")) buildCommand = _command;
          if (options.envs) {
            startCommand = _command;
            appEnv = options.envs;
          }
          return { stdout: "node", wait: () => new Promise(() => {}) };
        },
      },
    };
  });

  const urls = [];
  t.mock.method(globalThis, "fetch", async (request) => {
    const url = typeof request === "string" ? request : request.url;
    if (url === "https://api.sandbox.example/sandboxes") {
      createPayload = await request.json();
      return new Response(JSON.stringify({
        sandboxID: "test",
        envdVersion: "0.6.13",
        envdAccessToken: "test",
      }), { headers: { "content-type": "application/json" } });
    }
    urls.push(url);
    return url.startsWith("https://3001-")
      ? new Response(null, { status: 404 })
      : new Response("<html></html>", { headers: { "content-type": "text/html" } });
  });

  await createSandboxRuntime().start(
    { deployment_id: "test", sha: "test", gitlab_project_id: 1 },
    fileURLToPath(import.meta.url),
    { env: { DEPLOY_RUN_PORT: "5000" } },
  );
  assert.equal(createPayload.autoPause, true, "creation must pause instead of destroy on timeout");
  assert.deepEqual(createPayload.autoResume, { enabled: true });
  assert.equal(createPayload.timeout, sandboxLifetimeMs / 1000);
  assert.equal(createPayload.templateID, "test");
  assert.ok(writes.includes("/var/tmp/protokit-source.tar.gz"));
  assert.ok(commands.some(({ command }) =>
    command.includes("tar -xzf /var/tmp/protokit-source.tar.gz --strip-components=1 -C /var/tmp/protokit-source")
  ));
  assert.match(buildCommand, /corepack enable --install-directory \/var\/tmp\/protokit-node\/bin pnpm && pnpm install --frozen-lockfile && pnpm run build/);
  for (const command of [buildCommand, startCommand]) {
    assert.equal(commands.find((run) => run.command === command)?.cwd, "/var/tmp/protokit-source");
    assert.ok(command.startsWith("export PATH=/var/tmp/protokit-node/bin:$PATH; "));
  }
  assert.match(startCommand, /npm start/);
  assert.equal(appEnv.PORT, "3001");
  assert.equal(appEnv.DEPLOY_RUN_PORT, appEnv.PORT);
  assert.deepEqual(urls, [
    "https://3001-test.sandbox.example/",
    "https://3000-test.sandbox.example/",
  ]);

  await t.test("report the failing phase and diagnostic without raw output", async () => {
    const run = () => createSandboxRuntime().start(
      { deployment_id: "failure", sha: "test", gitlab_project_id: 1 },
      fileURLToPath(import.meta.url),
      { env: {} },
    );
    failedStage = "build";
    await assert.rejects(run, { message: "沙箱构建失败（退出码 1） · src/view.ts:8:4 TS2322 TypeScript 类型不匹配" });
    failedStage = "start";
    await assert.rejects(run, /沙箱应用启动失败.*端口.*EADDRINUSE/);
    failedStage = undefined;
  });

  await t.test("serve a Next static export from out without starting npm", async () => {
    exported = true;
    await createSandboxRuntime().start(
      { deployment_id: "export", sha: "test", gitlab_project_id: 1 },
      fileURLToPath(import.meta.url),
      { env: { SERVER_ONLY: "test" } },
    );
    assert.ok(writes.includes("/tmp/protokit-sandbox-static.mjs"));
    assert.match(startCommand, /sandbox-static\.mjs --next-export$/);
    assert.equal(commands.find((run) => run.command === startCommand)?.cwd, "/var/tmp/protokit-source/out");
    assert.equal(appEnv.SERVER_ONLY, undefined);
  });
});

test("reconciliation leaves a ready sandbox paused until it receives traffic", async (t) => {
  for (const [key, value] of Object.entries({
    RUNNER_SANDBOX_NAMESPACE: "test",
    RUNNER_SANDBOX_TEMPLATE: "test",
    E2B_DOMAIN: "sandbox.example",
    E2B_API_KEY: "test",
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  t.mock.method(Sandbox, "list", () => ({
    hasNext: true,
    async nextItems() {
      this.hasNext = false;
      return [{
        sandboxId: "idle",
        metadata: { protokitNamespace: "test", deploymentId: "ready" },
        state: "paused",
        endAt: new Date(Date.now() - 1_000),
      }];
    },
  }));
  const connect = t.mock.method(Sandbox, "connect", async () => {
    throw new Error("idle sandboxes must not be proactively resumed");
  });
  t.mock.method(Sandbox, "setTimeout", async () => {
    throw new Error("paused sandboxes must not have their running timeout renewed");
  });
  const routes = new Map();
  await createSandboxRuntime().reconcile(new Set(["ready"]), new Set(["ready"]), routes);
  assert.equal(connect.mock.callCount(), 0);
  assert.equal(routes.get("ready").id, "idle");
});

test("wake connects only paused sandboxes in this namespace", async (t) => {
  const previous = process.env;
  process.env = { ...previous, RUNNER_SANDBOX_NAMESPACE: "test", RUNNER_SANDBOX_TEMPLATE: "test",
    E2B_DOMAIN: "sandbox.example", E2B_API_KEY: "test" };
  t.after(() => { process.env = previous; });
  t.mock.method(Sandbox, "getInfo", async (id) => ({
    state: id === "running" ? "running" : "paused",
    metadata: { protokitNamespace: id === "foreign" ? "other" : "test" },
  }));
  const connect = t.mock.method(Sandbox, "connect", async () => {});
  const runtime = createSandboxRuntime();
  assert.equal(await runtime.wake("foreign"), false);
  assert.equal(await runtime.wake("running"), true);
  assert.equal(await runtime.wake("paused"), true);
  assert.equal(connect.mock.callCount(), 1);
  assert.equal(connect.mock.calls[0].arguments[0], "paused");
  assert.equal(connect.mock.calls[0].arguments[1].timeoutMs, sandboxLifetimeMs);
});

test("retention keeps historical sandboxes asleep and removes deleted versions", async (t) => {
  const previous = process.env;
  process.env = { ...previous, RUNNER_SANDBOX_NAMESPACE: "versions", RUNNER_SANDBOX_TEMPLATE: "test",
    E2B_DOMAIN: "sandbox.example", E2B_API_KEY: "test" };
  t.after(() => { process.env = previous; });
  t.mock.method(Sandbox, "list", () => ({
    hasNext: true,
    async nextItems() {
      this.hasNext = false;
      return ["old", "live", "removed"].map(id => ({
        sandboxId: id, metadata: { protokitNamespace: "versions", deploymentId: id },
        state: id === "live" ? "running" : "paused", endAt: new Date(Date.now() + 2 * 86400000),
      }));
    },
  }));
  const kill = t.mock.method(Sandbox, "kill", async () => true);
  const connect = t.mock.method(Sandbox, "connect", async () => {});
  const routes = new Map();
  const kept = new Set(["live", "old"]);
  const runtime = createSandboxRuntime();
  const states = await runtime.reconcile(kept, kept, routes);
  assert.equal(states.get("old"), "paused");
  assert.equal(routes.get("old").id, "old");
  assert.equal(routes.get("live").id, "live");
  assert.equal(connect.mock.callCount(), 0);
  assert.deepEqual(kill.mock.calls.map(call => call.arguments[0]), ["removed"]);
  t.mock.method(Sandbox, "getInfo", async () => { throw new Error("temporary timeout"); });
  assert.equal(await runtime.missingState("old"), "unavailable");
});
