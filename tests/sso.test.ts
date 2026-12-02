import { test } from "node:test";
import assert from "node:assert/strict";
import {
  startLogin,
  completeLogin,
  consumeLogin,
  parseIdentity,
} from "../src/lib/sso/flow.server.ts";

process.env["SSO_COOKIE_SECRET"] =
  "local-unit-test-secret-not-a-production-key";
process.env["SSO_SITE_URL"] = "http://localhost:3000";
const origin = "http://localhost:3000";
const identity = {
  mail: "Example@360.cn",
  user: "example",
  display: "测试",
  memberOf: "CN=Domain Users,CN=Users,DC=corp,DC=qihoo,DC=net",
};
const cookie = (res: Response) => res.headers.get("set-cookie")!.split(";")[0]!;
async function begin() {
  const response = await startLogin(
    new Request(`${origin}/api/public/sso/start`),
  );
  const location = new URL(response.headers.get("location")!);
  const ref = location.searchParams.get("ref")!;
  const callback = new URL(ref);
  callback.searchParams.set("sid", "test-once-only-sid");
  return { response, ref, callback };
}

test("SSO uses exact ref and trades a bound cookie for a one-time token without URL leakage", async () => {
  const { response, ref, callback } = await begin();
  assert.match(response.headers.get("set-cookie")!, /HttpOnly; SameSite=Lax/);
  let issued = 0;
  const complete = await completeLogin(
    new Request(callback, { headers: { cookie: cookie(response) } }),
    async (user) => {
      issued++;
      assert.equal(user.mail, "example@360.cn");
      return "secret-test-hash";
    },
    async (input) => {
      const url = new URL(String(input));
      assert.equal(url.searchParams.get("ref"), ref);
      assert.equal(url.searchParams.get("sid"), "test-once-only-sid");
      return Response.json(identity);
    },
  );
  assert.equal(issued, 1);
  assert.equal(complete.headers.get("location"), "/auth/sso");
  assert.ok(!complete.headers.get("set-cookie")!.includes("secret-test-hash"));
  const consume = await consumeLogin(
    new Request(`${origin}/api/public/sso/consume`, {
      method: "POST",
      headers: { origin, cookie: cookie(complete) },
    }),
  );
  assert.equal(consume.status, 200);
  assert.deepEqual(await consume.json(), { tokenHash: "secret-test-hash" });
  assert.match(consume.headers.get("set-cookie")!, /Max-Age=0/);
});

test("missing, mismatched and tampered browser state cannot reach SSO or issue login tokens", async () => {
  const { response, callback } = await begin();
  for (const value of ["", cookie(response) + "tampered"]) {
    const result = await completeLogin(
      new Request(callback, { headers: { cookie: value } }),
      async () => {
        throw new Error("must not issue");
      },
      async () => {
        assert.fail("must not call SSO");
      },
    );
    assert.equal(
      result.headers.get("location"),
      "/auth?sso_error=invalid_state",
    );
  }
  callback.searchParams.set("state", "wrong");
  const result = await completeLogin(
    new Request(callback, { headers: { cookie: cookie(response) } }),
    async () => {
      assert.fail("must not issue");
    },
  );
  assert.equal(result.headers.get("location"), "/auth?sso_error=invalid_state");
});

test("None, wrong domains and failed upstream responses do not authenticate", async () => {
  assert.throws(() => parseIdentity("None"));
  assert.throws(() =>
    parseIdentity(JSON.stringify({ ...identity, mail: "example@qiku.com" })),
  );
  assert.throws(() =>
    parseIdentity(
      JSON.stringify({ ...identity, memberOf: "DC=external,DC=net" }),
    ),
  );
  for (const body of [
    "None",
    JSON.stringify({ ...identity, mail: "example@qiku.com" }),
  ]) {
    const { response, callback } = await begin();
    const result = await completeLogin(
      new Request(callback, { headers: { cookie: cookie(response) } }),
      async () => {
        assert.fail("must not issue");
      },
      async () => new Response(body),
    );
    assert.match(result.headers.get("location")!, /^\/auth\?sso_error=/);
    assert.match(result.headers.get("set-cookie")!, /Max-Age=0/);
  }
});

test("token consumption requires same origin and completed login", async () => {
  const { response } = await begin();
  const other = await consumeLogin(
    new Request(`${origin}/api/public/sso/consume`, {
      method: "POST",
      headers: { origin: "https://other.example", cookie: cookie(response) },
    }),
  );
  assert.equal(other.status, 403);
  const incomplete = await consumeLogin(
    new Request(`${origin}/api/public/sso/consume`, {
      method: "POST",
      headers: { origin, cookie: cookie(response) },
    }),
  );
  assert.equal(incomplete.status, 401);
});

test("expired browser flow, failed SSO requests and token creation errors cannot log in", async () => {
  const { response, callback } = await begin();
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 16 * 60_000;
    const expired = await completeLogin(
      new Request(callback, { headers: { cookie: cookie(response) } }),
      async () => {
        assert.fail("must not issue");
      },
    );
    assert.equal(
      expired.headers.get("location"),
      "/auth?sso_error=invalid_state",
    );
  } finally {
    Date.now = realNow;
  }
  for (const fetchSso of [
    async () => new Response("unavailable", { status: 503 }),
    async () => {
      throw new Error("network failure");
    },
    async () => Response.json(identity),
  ]) {
    const result = await completeLogin(
      new Request(callback, { headers: { cookie: cookie(response) } }),
      async () => {
        throw new Error("token generation failed");
      },
      fetchSso,
    );
    assert.equal(
      result.headers.get("location"),
      "/auth?sso_error=authentication_failed",
    );
  }
});

test("production callbacks follow the configured HTTP or HTTPS origin", async () => {
  const oldMode = process.env["NODE_ENV"];
  const oldSite = process.env["PUBLIC_SITE_URL"];
  const oldSso = process.env["SSO_SITE_URL"];
  process.env["NODE_ENV"] = "production";
  delete process.env["SSO_SITE_URL"];
  try {
    for (const scheme of ["http", "https"]) {
      process.env["PUBLIC_SITE_URL"] = `${scheme}://protokit.qihoo.net`;
      const response = await startLogin(
        new Request("http://container:3000/api/public/sso/start"),
      );
      const ref = new URL(response.headers.get("location")!).searchParams.get(
        "ref",
      )!;
      assert.equal(new URL(ref).origin, `${scheme}://protokit.qihoo.net`);
      assert.equal(
        response.headers.get("set-cookie")!.includes("; Secure"),
        scheme === "https",
      );
    }
  } finally {
    for (const [key, value] of Object.entries({
      NODE_ENV: oldMode,
      PUBLIC_SITE_URL: oldSite,
      SSO_SITE_URL: oldSso,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
