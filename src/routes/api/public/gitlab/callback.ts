import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/gitlab/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const code = url.searchParams.get("code");
        const state = url.searchParams.get("state");

        const { verifyState } = await import("@/lib/gitlab/crypto.server");
        const { exchangeCodeAndSave, redirectUri } = await import("@/lib/gitlab/api.server");
        const { currentOrigin } = await import("@/lib/gitlab/origin.server");

        const origin = currentOrigin();
        const usedRedirectUri = await redirectUri(origin);
        const back = (params: string) =>
          new Response(null, { status: 302, headers: { location: `/dashboard?${params}` } });
        const fail = (msg: string) =>
          back(
            `gitlab=error&msg=${encodeURIComponent(msg.slice(0, 500))}` +
              `&redirect_uri=${encodeURIComponent(usedRedirectUri)}`,
          );

        // GitLab 授权页直接拒绝时会把错误带回回调地址。
        const oauthError = url.searchParams.get("error");
        if (oauthError) {
          const desc = url.searchParams.get("error_description") ?? "";
          return fail(
            `GitLab 拒绝了授权请求（${oauthError}${desc ? `：${desc}` : ""}）。` +
              `最常见原因是 GitLab 应用里配置的 Callback URL 与本站使用的 redirect_uri 不一致。` +
              `本站当前使用的 redirect_uri：${usedRedirectUri}。` +
              `请登录 GitLab → 头像 → Preferences → Applications，编辑本应用，把 Callback URL 填成完全一致的地址（https、域名、无结尾斜杠、无查询参数），保存后重新连接。`,
          );
        }

        if (!code || !state) return fail("授权回调缺少 code 或 state 参数，请重新发起连接。");

        const userId = await verifyState(state);
        if (!userId) return fail("授权状态校验失败（state 无效或已过期），请重新发起连接。");

        try {
          await exchangeCodeAndSave(userId, code, origin);
          return back("gitlab=connected");
        } catch (error) {
          return fail(error instanceof Error ? error.message : "授权失败");
        }
      },
    },
  },
});
