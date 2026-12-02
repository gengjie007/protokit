import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Sandbox } from "e2b";
import { createSandboxRuntime, sandboxLifetimeMs } from "../deploy/runner/sandbox.mjs";

test("sandbox lifetime defaults to 365 days in SDK milliseconds", () => {
  assert.equal(sandboxLifetimeMs, 31_536_000_000);
});

test("sandbox passes the managed port to wrapper scripts and probes the preview", async (t) => {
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

  let appEnv;
  t.mock.method(Sandbox, "betaCreate", async () => ({
    sandboxId: "test",
    files: { write: async () => {} },
    commands: {
      async run(_command, options) {
        if (options.envs) appEnv = options.envs;
        return { stdout: "node", wait: () => new Promise(() => {}) };
      },
    },
  }));

  const urls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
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
  assert.equal(appEnv.PORT, "3001");
  assert.equal(appEnv.DEPLOY_RUN_PORT, appEnv.PORT);
  assert.deepEqual(urls, [
    "https://3001-test.sandbox.example/",
    "https://3000-test.sandbox.example/",
  ]);
});
