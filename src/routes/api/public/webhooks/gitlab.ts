import { createFileRoute } from "@tanstack/react-router";

type Payload = {
  object_kind?: string;
  ref?: string;
  after?: string;
  project_id?: number;
  project?: { id?: number };
  user_name?: string;
  user?: { name?: string };
  commit?: { id?: string; message?: string; author?: { name?: string } };
  commits?: { id: string; message: string; author?: { name?: string } }[];
};

export const Route = createFileRoute("/api/public/webhooks/gitlab")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const token = request.headers.get("x-gitlab-token") ?? "";
        const raw = await request.text();

        let payload: Payload;
        try {
          payload = JSON.parse(raw) as Payload;
        } catch {
          return new Response("bad payload", { status: 400 });
        }

        const kind = payload.object_kind ?? "push";
        if (kind !== "push") {
          return new Response("ignored", { status: 200 });
        }

        const gitlabProjectId = payload.project_id ?? payload.project?.id ?? null;
        const branch = typeof payload.ref === "string" && payload.ref.startsWith("refs/heads/") ? payload.ref.slice(11) : "";
        if (!gitlabProjectId || !branch) return new Response("ignored", { status: 200 });

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { safeEqual } = await import("@/lib/gitlab/crypto.server");

        const { data: projects, error: lookupError } = await supabaseAdmin
          .from("projects")
          .select(
            "id, user_id, gitlab_project_id, gitlab_branch, webhook_secret, site_type, runner_binding_id",
          )
          .eq("gitlab_project_id", gitlabProjectId)
          .eq("gitlab_branch", branch);

        if (lookupError) return new Response("temporarily unavailable", { status: 503 });

        const project = (projects ?? []).find(
          (p) => p.webhook_secret && token && safeEqual(p.webhook_secret, token),
        );
        if (!project) return new Response("unauthorized", { status: 401 });

        const row = {
          id: project.id,
          user_id: project.user_id,
          gitlab_project_id: project.gitlab_project_id,
          gitlab_branch: project.gitlab_branch,
        };

        // 删除分支的推送不部署
        if (payload.after && /^0+$/.test(payload.after)) {
          return new Response("ignored", { status: 200 });
        }

        const head = payload.commits?.[payload.commits.length - 1];
        const sha = payload.after ?? head?.id ?? null;
        if (project.site_type === "fullstack") {
          if (!payload.after || !/^[0-9a-f]{40}$/.test(payload.after)) {
            return new Response("bad commit", { status: 400 });
          }
          try {
            const { enqueueBranchHead } = await import("@/lib/gitlab/runner.server");
            const result = await enqueueBranchHead(
              { ...row, runner_binding_id: project.runner_binding_id },
              payload.after,
            );
            return new Response(result ? "accepted" : "ignored", { status: result ? 202 : 200 });
          } catch {
            return new Response("queue unavailable", { status: 503 });
          }
        }

        void (async () => {
          try {
            if (sha) {
              const { getAccessToken, latestCommit } = await import("@/lib/gitlab/api.server");
              const accessToken = await getAccessToken(row.user_id);
              const latest = await latestCommit(accessToken, row.gitlab_project_id!, row.gitlab_branch!);
              if (latest.id !== sha) return;

              const { data: existing, error } = await supabaseAdmin
                .from("deployments")
                .select("id")
                .eq("project_id", row.id)
                .eq("commit_sha", sha)
                .in("status", ["uploading", "building", "ready"])
                .limit(1)
                .maybeSingle();
              if (error) throw error;
              if (existing) return;
            }

            const { deployFromGitlab } = await import("@/lib/gitlab/deploy.server");
            await deployFromGitlab(row, {
              sha,
              message: head?.message?.split("\n")[0] ?? null,
              author: payload.user_name ?? head?.author?.name ?? null,
            });
          } catch (error) {
            console.error("[gitlab-webhook] deploy failed", error);
          }
        })();

        return new Response("accepted", { status: 202 });
      },
    },
  },
});
