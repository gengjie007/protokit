import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

const payload = z.object({
  deploymentId: z.string().uuid(),
  leaseId: z.string().uuid(),
});

export const Route = createFileRoute("/api/internal/runner/gitlab-credential")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const secret = process.env["RUNNER_CONTROL_SECRET"];
        if (!secret) return new Response(null, { status: 404 });
        const { safeEqual } = await import("@/lib/gitlab/crypto.server");
        if (
          !safeEqual(
            request.headers.get("authorization") ?? "",
            `Bearer ${secret}`,
          )
        ) {
          return new Response(null, { status: 401 });
        }

        const input = payload.safeParse(await request.json().catch(() => null));
        if (!input.success) return new Response(null, { status: 400 });

        const { supabaseAdmin } =
          await import("@/integrations/supabase/client.server");
        const { data: job, error } = await supabaseAdmin
          .from("runner_jobs")
          .select(
            "project_id,binding_id,gitlab_origin,gitlab_project_id,branch,is_preview",
          )
          .eq("deployment_id", input.data.deploymentId)
          .eq("lease_id", input.data.leaseId)
          .eq("state", "building")
          .gt("lease_until", new Date().toISOString())
          .maybeSingle();
        if (error) return new Response(null, { status: 503 });
        if (!job) return new Response(null, { status: 404 });

        const { data: project, error: projectError } = await supabaseAdmin
          .from("projects")
          .select("user_id,runner_target_id,gitlab_branch")
          .eq("id", job.project_id)
          .eq("site_type", "fullstack")
          .eq("runner_binding_id", job.binding_id)
          .eq("gitlab_project_id", job.gitlab_project_id)
          .maybeSingle();
        if (projectError) return new Response(null, { status: 503 });
        if (
          !project ||
          (!job.is_preview &&
            (project.runner_target_id !== input.data.deploymentId ||
              project.gitlab_branch !== job.branch))
        )
          return new Response(null, { status: 404 });

        const { getAccessToken, gitlabBaseUrl } =
          await import("@/lib/gitlab/api.server");
        try {
          if (job.gitlab_origin !== (await gitlabBaseUrl()))
            return new Response(null, { status: 409 });
          const token = await getAccessToken(project.user_id);
          return Response.json(
            { token },
            { headers: { "cache-control": "no-store" } },
          );
        } catch {
          return new Response(null, { status: 502 });
        }
      },
    },
  },
});
