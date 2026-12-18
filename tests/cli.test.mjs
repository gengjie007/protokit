import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import {
  existsSync,
  readFileSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { commands } from "../cli/commands.mjs";
const run = promisify(execFile);
async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}
test("offline CLI, production routes and isolated Supabase REST fixture", async (t) => {
  if (
    !existsSync(".output/server/index.mjs") ||
    !existsSync("public/cli/version.json")
  )
    await run("npm", ["run", "build"], {
      env: { ...process.env, DEPLOY_TARGET: "node" },
      maxBuffer: 8 * 1024 ** 2,
    });
  const dir = mkdtempSync(join(tmpdir(), "pkt-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { filename, hash } = JSON.parse(
    readFileSync("public/cli/version.json"),
  );
  const file = join(process.cwd(), "public/cli", filename);
  assert.equal(
    createHash("sha256").update(readFileSync(file)).digest("hex"),
    hash,
  );
  await run("npm", [
    "install",
    "--offline",
    "--no-audit",
    "--no-fund",
    "--prefix",
    dir,
    file,
  ]);
  const bin = join(dir, "node_modules/.bin/protokit");
  const help = (await run(bin, ["--help"])).stdout;
  for (const [cmd] of commands) assert.ok(help.includes(cmd), cmd);
  const raw = "pkt_" + "a".repeat(64);
  const project = {
    id: crypto.randomUUID(),
    slug: "demo",
    site_type: "static",
    source: "upload",
    current_deployment_id: null,
  };
  const dep = { id: crypto.randomUUID(), version: 1, status: "ready" };
  const token = {
    id: crypto.randomUUID(),
    user_id: crypto.randomUUID(),
    scopes: ["read"],
    projects: [project.id],
  };
  let active = true,
    uploads = 0,
    saved,
    jobs = 0;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey(
    "raw",
    createHash("sha256").update("fixture").digest(),
    "AES-GCM",
    false,
    ["encrypt"],
  );
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    Buffer.from("fake-gitlab"),
  );
  const ciphertext = Buffer.concat([iv, new Uint8Array(encrypted)]).toString(
    "base64",
  );
  let hookWrites = 0;
  const mock = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost"),
      q = url.searchParams;
    let body = Buffer.alloc(0);
    for await (const chunk of req) body = Buffer.concat([body, chunk]);
    const send = (data, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    const post = req.method === "POST";
    if (url.pathname.startsWith("/api/v4/")) {
      assert.equal(req.headers.authorization, "Bearer fake-gitlab");
      if (url.pathname.includes("/hooks")) {
        hookWrites++;
        return send({ id: 10 });
      }
      if (url.pathname.includes("/branches/")) {
        const branch = decodeURIComponent(url.pathname.split("/branches/")[1]);
        return ["main", "feature/dev"].includes(branch)
          ? send({ name: branch, commit: { id: "a".repeat(40) } })
          : send({ message: "Branch Not Found" }, 404);
      }
      if (url.pathname.includes("/commits/"))
        return send({ id: "a".repeat(40), title: "demo", author_name: "test" });
      if (decodeURIComponent(url.pathname).endsWith("/team/other"))
        return send({ id: 13, path_with_namespace: "team/other" });
      return send({ id: 12, path_with_namespace: "team/demo" });
    }
    switch (url.pathname.split("/").pop()) {
      case "manage_deployment": {
        const args = JSON.parse(body);
        assert.equal(args.p_expected, project.current_deployment_id);
        assert.equal(args.p_user, token.user_id);
        assert.equal(args.p_project, project.id);
        assert.equal(args.p_id, dep.id);
        if (args.p_action === "promote") project.current_deployment_id = dep.id;
        return send(dep);
      }
      case "gitlab_settings":
        return send([]);
      case "gitlab_connections":
        return send([{ access_token_ciphertext: ciphertext }]);
      case "enqueue_runner_job":
        jobs++;
        return send({ deployment_id: dep.id, version: jobs, status: "queued" });
      case "cli_tokens":
        if (req.method === "PATCH") return send([]);
        assert.equal(
          q.get("digest"),
          "eq." + createHash("sha256").update(raw).digest("hex"),
        );
        assert.equal(q.get("revoked_at"), "is.null");
        assert.match(q.get("expires_at"), /^gt\./);
        return send(active ? [token] : []);
      case "cli_audit":
        if (post) {
          const row = JSON.parse(body);
          if (row.request_key && saved) return send({ code: "23505" }, 409);
          if (row.request_key) saved = row;
        } else if (req.method === "GET") return send(saved);
        else if (saved && JSON.parse(body).result)
          Object.assign(saved, JSON.parse(body));
        return send({ id: "audit" });
      case "projects":
        if (q.get("select") === "id,current_deployment_id,site_type")
          return send([project]);
        assert.equal(q.get("user_id"), "eq." + token.user_id);
        if (req.method === "PATCH") {
          Object.assign(project, JSON.parse(body));
          return send([]);
        }
        if (q.has("slug") || q.get("id")?.startsWith("in."))
          assert.equal(q.get("id"), "in.(" + project.id + ")");
        return send(q.get("slug") === "eq.foreign" ? [] : [project]);
      case "deployments":
        if (post) {
          uploads++;
          return send(dep);
        }
        if (req.method === "PATCH") return send([]);
        assert.equal(q.get("project_id"), "eq." + project.id);
        if (q.get("select") === "runtime_state,user_id") return send([dep]);
        assert.equal(q.get("user_id"), "eq." + token.user_id);
        return send([dep]);
      case "deployment_stages":
        return send([]);
      case "deployment_logs":
        return send([{ seq: 1, message: "ok" }]);
      case "index.html":
        return send({ Key: "index.html" });
      case "deployment_files":
      case "append_deployment_trace":
        return send([]);
      default:
        return send({ message: "unexpected " + url.pathname }, 500);
    }
  });
  const supabase = await listen(mock);
  t.after(() => mock.close());
  const probe = createServer(),
    base = await listen(probe);
  await new Promise((r) => probe.close(r));
  const app = spawn(process.execPath, [".output/server/index.mjs"], {
    env: {
      ...process.env,
      PORT: new URL(base).port,
      HOST: "127.0.0.1",
      PUBLIC_SITE_URL: base,
      GITLAB_TOKEN_ENC_KEY: "fixture",
      GITLAB_INSTANCE_URL: supabase,
      RUNNER_SANDBOX_DIRECT_DOMAIN: "",
      RUNNER_PREVIEW_DOMAIN: "test.invalid",
      RUNNER_PILOT_BINDING: "",
      PUBLIC_WEBHOOK_ORIGIN: base,
      SUPABASE_URL: supabase,
      SUPABASE_SERVICE_ROLE_KEY: "fixture",
    },
    stdio: "inherit",
  });
  t.after(() => app.kill("SIGKILL"));
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(base + "/cli/version.json")).ok) break;
    } catch {}
    await sleep(50);
  }
  assert.equal((await fetch(base + "/api/v1/me")).status, 401);
  assert.equal((await fetch(base + "/docs/cli")).status, 200);
  assert.match(await (await fetch(base)).text(), /docs\/cli/);
  async function cli(args, exit = 0) {
    const out = await run(bin, [...args, "--json", "--no-input"], {
      env: { ...process.env, PROTOKIT_SERVER: base, PROTOKIT_TOKEN: raw },
    }).catch((e) => e);
    assert.equal(
      out.code ?? 0,
      exit,
      args.join(" ") + " " + out.stdout + out.stderr,
    );
    return JSON.parse(out.stdout).data;
  }
  assert.equal((await cli(["whoami"])).userId, token.user_id);
  assert.equal((await cli(["project", "list"]))[0].slug, "demo");
  await cli(["project", "get", "foreign"], 5);
  await cli(["project", "delete", "demo"], 2);
  await cli(["project", "delete", "demo", "--yes"], 4);
  await cli(["gitlab", "connect"], 4);
  token.scopes.push("manage");
  await cli(["project", "create", "test", "--type", "static"], 4);
  const deploy = [
    "deploy",
    "demo",
    join(dir, "site"),
    "--wait",
    "--idempotency-key",
    "test",
  ];
  const { mkdirSync } = await import("node:fs");
  mkdirSync(deploy[2]);
  writeFileSync(join(deploy[2], "index.html"), "<html>ok</html>");
  await cli(deploy.slice(0, 3), 4);
  token.scopes.push("publish");
  assert.equal((await cli(deploy)).version, 1);
  assert.equal((await cli(deploy)).version, 1);
  assert.equal(uploads, 1);
  writeFileSync(join(deploy[2], "index.html"), "changed");
  await cli(deploy, 6);
  assert.equal(
    (await cli(["deployment", "logs", "demo", "v1", "--follow"])).logs[0]
      .message,
    "ok",
  );
  dep.status = "failed";
  await cli(["deployment", "wait", "demo", "1"], 7);
  project.site_type = "fullstack";
  project.user_id = token.user_id;
  const repo = ["--repo", "team/demo", "--branch"];
  for (const ref of ["a".repeat(40), "v1.0", "missing"]) {
    await cli(["repo", "bind", "demo", ...repo, ref], 2);
  }
  assert.equal(hookWrites, 0);
  assert.equal(jobs, 0);
  assert.equal(
    (await cli(["repo", "bind", "demo", ...repo, "main"])).version,
    1,
  );
  await cli(["repo", "bind", "demo", ...repo, "main"], 6);
  const before = structuredClone(project);
  await cli(
    [
      "repo",
      "switch",
      "demo",
      "--repo",
      "team/other",
      "--branch",
      "a".repeat(40),
      "--yes",
    ],
    2,
  );
  assert.deepEqual(project, before);
  assert.equal(hookWrites, 1);
  assert.equal(jobs, 1);
  assert.equal(
    (await cli(["repo", "switch", "demo", ...repo, "feature/dev", "--yes"]))
      .version,
    2,
  );
  assert.equal((await cli(["repo", "get", "demo"])).branch, "feature/dev");
  assert.equal((await cli(["repo", "sync", "demo"])).version, 3);
  await cli([
    "repo",
    "switch",
    "demo",
    "--repo",
    "team/other",
    "--branch",
    "main",
    "--yes",
  ]);
  assert.equal((await cli(["repo", "get", "demo"])).id, 13);
  await cli(["repo", "switch", "demo", ...repo, "main", "--yes"]);
  assert.equal((await cli(["repo", "get", "demo"])).id, 12);
  dep.status = "ready";
  Object.assign(dep, {
    source: "gitlab",
    source_repo: 12,
    commit_sha: "a".repeat(40),
  });
  await cli(["deployment", "promote", "demo", "v1", "--yes"]);
  assert.equal(project.current_deployment_id, dep.id);
  assert.equal((await cli(["deployment", "current", "demo"])).id, dep.id);
  assert.equal(
    (
      await fetch(base + "/api/v1/projects/demo/deployments/1/promote", {
        method: "POST",
        headers: { Authorization: "Bearer " + raw },
        body: JSON.stringify({ expected: null }),
      })
    ).status,
    409,
  );
  await cli(["deployment", "redeploy", "demo", "v1"]);
  await cli(["deployment", "delete", "demo", "v1", "--yes"], 4);
  await cli(["repo", "unbind", "demo", "--yes"]);
  assert.equal(project.gitlab_project_id, null);
  active = false;
  await cli(["whoami"], 3);
});
