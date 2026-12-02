import { test } from "node:test";
import assert from "node:assert/strict";
import { proxySupabaseRequest } from "../src/lib/supabase-proxy.server.ts";

test("browser Auth requests reach the configured Supabase API", async () => {
  const response = await proxySupabaseRequest(
    new Request(
      "http://protokit.qihoo.net/api/public/supabase/auth/v1/verify",
      {
        method: "POST",
        headers: {
          apikey: "public-key",
          cookie: "site-session=private",
          "content-type": "application/json",
        },
        body: '{"type":"email"}',
      },
    ),
    "http://supabase.internal:8000",
    async (input, init) => {
      assert.equal(
        String(input),
        "http://supabase.internal:8000/auth/v1/verify",
      );
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init?.headers).get("apikey"), "public-key");
      assert.equal(new Headers(init?.headers).get("cookie"), null);
      assert.equal(
        new TextDecoder().decode(init?.body as ArrayBuffer),
        '{"type":"email"}',
      );
      return Response.json({ ok: true });
    },
  );
  assert.deepEqual(await response.json(), { ok: true });
});

test("proxy rejects paths outside the public Supabase API", async () => {
  for (const path of [
    "/other",
    "/auth/v1/admin/users",
    "/auth/v1/admin%2Fusers",
    "/auth/v1/../admin/users",
  ]) {
    const response = await proxySupabaseRequest(
      new Request(`http://protokit.qihoo.net/api/public/supabase${path}`),
      "http://supabase.internal:8000",
      async () => assert.fail("must not forward"),
    );
    assert.equal(response.status, 404);
  }
});
