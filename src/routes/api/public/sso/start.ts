import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/sso/start")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { startLogin } = await import("@/lib/sso/flow.server");
        return startLogin(request);
      },
    },
  },
});
