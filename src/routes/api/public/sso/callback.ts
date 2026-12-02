import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/sso/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { completeLogin } = await import("@/lib/sso/flow.server");
        return completeLogin(request, async (identity) => {
          const { supabaseAdmin } =
            await import("@/integrations/supabase/client.server");
          // Supabase reuses the same email's user ID, preserving project ownership.
          // generateLink creates missing users without sending an email or changing passwords.
          const { data, error } = await supabaseAdmin.auth.admin.generateLink({
            type: "magiclink",
            email: identity.mail,
          });
          if (error || !data.properties?.hashed_token) {
            console.error(
              "[SSO] Supabase token creation failed",
              error?.code ?? "missing_token",
            );
            throw new Error("无法建立本站登录会话");
          }
          return data.properties.hashed_token;
        });
      },
    },
  },
});
