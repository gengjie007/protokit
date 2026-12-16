import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/v/$slug/$deploymentId/$")({
  server: {
    handlers: {
      GET: async ({ params, request }) => {
        const { servePreview } = await import("@/lib/preview.server");
        return servePreview(
          params.slug,
          params._splat ?? "",
          new URL(request.url).search,
          params.deploymentId,
        );
      },
    },
  },
});
