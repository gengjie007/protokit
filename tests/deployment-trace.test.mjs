import { test } from "node:test";
import assert from "node:assert/strict";
import { createTrace } from "../deploy/runner/trace.mjs";

test("trace preserves lease and strips credentials across chunks before persistence", async () => {
  const rows = [];
  const trace = createTrace(
    { deployment_id: "demo", lease_id: "attempt" },
    async (name, args) => {
      assert.equal(name, "append_deployment_trace");
      assert.equal(args.p_lease, "attempt");
      rows.push(...args.p_events);
    },
  );
  trace.secrets.push("hiddenValue");
  trace.stage("install", "install");
  trace.feed("out", "Authorization: Bear");
  trace.feed(
    "out",
    "er hidden1\nhttps://user:hidden2@host/test\n-----BEGIN RSA PRIVATE KEY-----\nhidden3\n",
  );
  trace.feed("out", "-----END RSA PRIVATE KEY-----\n" + trace.marker + "\n");
  trace.feed("err", "error TS2322 hiddenValue token=hidden4\n");
  trace.feed("out", "warn deprecated\n");
  trace.feed("out", "built in 2s\n");
  await trace.close("out of memory");
  trace.feed("out", "hidden5\n");
  assert.doesNotMatch(JSON.stringify(rows), /hidden|PRIVATE KEY/);
  assert.deepEqual(
    rows.slice(-4).map((r) => r.level),
    ["error", "warn", "success", "error"],
  );
  assert.equal(rows.at(-1).step, "build");
  assert.match(rows.at(-4).message, /TS2322/);
});
test("batch writes are serialized and transport failure does not reject deployment", async () => {
  let calls = 0,
    active = 0,
    max = 0;
  const trace = createTrace({}, async () => {
    max = Math.max(max, ++active);
    await Promise.resolve();
    active--;
    if (!calls++) throw Error("offline");
  });
  for (let i = 0; i < 700; i++) trace.feed("out", "output\n");
  await trace.close();
  assert.equal(max, 1);
  assert.ok(calls > 1 && calls < 10);
});
