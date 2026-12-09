import assert from "node:assert/strict";
import { test } from "node:test";
import {
  sandboxPreviewResponse,
  waitForSandboxPreview,
} from "../src/lib/sandbox-preview.server.ts";

test("share entry retries cold-start responses and retains the requested path and query", async (t) => {
  const statuses = [403, 502, 200];
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    requests.push(url.href);
    return new Response("<html></html>", { status: statuses.shift() ?? 200 });
  });
  const target = new URL(
    "https://3000-test.sandbox.example/path/page?tab=details%20view",
  );
  const response = await sandboxPreviewResponse(target);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), target.href);
  assert.deepEqual(requests, Array(3).fill(target.origin + "/"));
});

test("simultaneous visits share a readiness check and later visits probe again", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response("ready");
  });
  const first = waitForSandboxPreview("https://concurrent.example");
  const second = waitForSandboxPreview("https://concurrent.example");
  assert.equal(first, second);
  assert.equal(await first, true);
  assert.equal(calls, 1);
  await waitForSandboxPreview("https://concurrent.example");
  assert.equal(calls, 2);
});

test("readiness has a bounded wait", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 503 }),
  );
  assert.equal(
    await waitForSandboxPreview("https://unavailable.example", 10),
    false,
  );
});

test("a slow wake displays an automatic retry page instead of redirecting to an error", async (t) => {
  let clock = 0;
  t.mock.method(Date, "now", () => (clock += 30_000));
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 503 }),
  );
  const response = await sandboxPreviewResponse(
    new URL("https://slow.example/"),
  );
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("retry-after"), "2");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("location"), null);
  assert.match(await response.text(), /http-equiv="refresh" content="2"/);
});
