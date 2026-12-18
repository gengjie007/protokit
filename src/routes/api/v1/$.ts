import { createFileRoute } from "@tanstack/react-router";
async function handle({ request }: { request: Request }) {
  return (await import("@/lib/cli-api.server")).handle(request);
}
export const Route = createFileRoute("/api/v1/$")({
  server: {
    handlers: { GET: handle, POST: handle, PATCH: handle, DELETE: handle },
  },
});
