import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

test("Next export serves nested pages and navigation data only from out", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "dlw-"));
  const socketPath = join(dir, "app.sock");
  const script = await readFile(new URL("../deploy/runner/sandbox-static.mjs", import.meta.url), "utf8");
  await writeFile(join(dir, "serve.mjs"), script.replace("/tmp/protokit-app.sock", socketPath));
  await mkdir(join(dir, "out/login"), { recursive: true });
  for (const file of ["out/index.html", "out/login/index.html", "out/login/index.txt", "package.json"])
    await writeFile(join(dir, file), file);
  const child = spawn(process.execPath, ["../serve.mjs", "--next-export"], { cwd: join(dir, "out") });
  t.after(async () => {
    child.kill();
    await rm(dir, { recursive: true, force: true });
  });
  await once(child, "spawn");
  const request = (path) => new Promise((resolve, reject) => {
    get({ socketPath, path }, async (res) => {
      let body = "";
      for await (const chunk of res) body += chunk;
      resolve([res.statusCode, body]);
    }).on("error", reject);
  });
  for (let i = 0; i < 50; i++) {
    if (await request("/").catch(() => false)) break;
    await delay(20);
  }
  for (const path of ["/login", "/login/"])
    assert.deepEqual(await request(path), [200, "out/login/index.html"]);
  assert.deepEqual(await request("/login/index.txt?_rsc=abc"), [200, "out/login/index.txt"]);
  assert.equal((await request("/package.json"))[0], 404);
});
