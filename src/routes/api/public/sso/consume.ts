import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/sso/consume")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { consumeLogin } = await import("@/lib/sso/flow.server");
        return consumeLogin(request);
      },
    },
  },
});
