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

test("a timed out wake stops automatic retries", async (t) => {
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
  assert.equal(response.headers.get("retry-after"), null);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("location"), null);
  const html = await response.text();
  assert.doesNotMatch(html, /http-equiv="refresh"/);
  assert.match(html, /未就绪/);
});

test("failed placement retries through Runner, then verifies the homepage before redirecting", async (t) => {
  const previous = process.env;
  process.env = { ...previous, RUNNER_WAKE_ORIGIN: "http://runner:8788", RUNNER_CONTROL_SECRET: "test" };
  t.after(() => { process.env = previous; });
  let wakes = 0;
  let probes = 0;
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    if (url.origin === "http://runner:8788") {
      assert.equal(url.pathname, "/wake/test");
      assert.equal(options.method, "POST");
      assert.equal(new Headers(options.headers).get("authorization"), "Bearer test");
      return new Response(null, { status: ++wakes === 1 ? 503 : 204 });
    }
    assert.equal(options.headers, undefined);
    probes++;
    return new Response(null, { status: wakes === 2 ? 200 : 502 });
  });
  const target = new URL("https://3000-test.sandbox.example/a?b=1");
  const response = await sandboxPreviewResponse(target);
  assert.equal(response.headers.get("location"), target.href);
  assert.equal(wakes, 2);
  assert.ok(probes >= 2);
});

test("persistent placement failures stop after three active attempts", async (t) => {
  const previous = process.env;
  process.env = { ...previous, RUNNER_WAKE_ORIGIN: "http://runner:8788", RUNNER_CONTROL_SECRET: "test" };
  t.after(() => { process.env = previous; });
  let wakes = 0;
  let probes = 0;
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.origin === "http://runner:8788") wakes++;
    else if (++probes === 13) return new Response("ready");
    return new Response(null, { status: 503 });
  });
  assert.equal(await waitForSandboxPreview("https://3000-limit.sandbox.example"), true);
  assert.equal(wakes, 3);
});
