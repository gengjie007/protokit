import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const gitlabStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { readStatus } = await import("./gitlab/actions.server");
    return readStatus(context.userId);
  });

export const gitlabAuthorizeUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { buildAuthorizeUrl } = await import("./gitlab/actions.server");
    return buildAuthorizeUrl(context.userId);
  });

export const gitlabDisconnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { removeConnection } = await import("./gitlab/actions.server");
    return removeConnection(context.userId);
  });

export const gitlabProjects = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => z.object({ search: z.string().max(100).default("") }).parse(data))
  .handler(async ({ context, data }) => {
    const { searchProjects } = await import("./gitlab/actions.server");
    return searchProjects(context.userId, data.search);
  });

export const gitlabBranches = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => z.object({ gitlabProjectId: z.number().int() }).parse(data))
  .handler(async ({ context, data }) => {
    const { branchesOf } = await import("./gitlab/actions.server");
    return branchesOf(context.userId, data.gitlabProjectId);
  });

export const gitlabLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    z
      .object({
        projectId: z.string().uuid(),
        gitlabProjectId: z.number().int(),
        gitlabPath: z.string().min(1).max(300),
        branch: z.string().min(1).max(200),
      })

      .parse(data),
  )
  .handler(async ({ context, data }) => {
    const { linkProject } = await import("./gitlab/actions.server");
    return linkProject(context.userId, data);
  });

export const gitlabUnlink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => z.object({ projectId: z.string().uuid() }).parse(data))
  .handler(async ({ context, data }) => {
    const { unlinkProject } = await import("./gitlab/actions.server");
    return unlinkProject(context.userId, data.projectId);
  });

export const gitlabCleanupBinding = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => z.object({ projectId: z.string().uuid() }).parse(data))
  .handler(async ({ context, data }) => {
    const { cleanupProjectBinding } = await import("./gitlab/actions.server");
    return cleanupProjectBinding(context.userId, data.projectId);
  });

export const gitlabSync = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => z.object({ projectId: z.string().uuid() }).parse(data))
  .handler(async ({ context, data }) => {
    const { syncProject } = await import("./gitlab/actions.server");
    return syncProject(context.userId, data.projectId);
  });

export const manageDeployment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    z
      .object({
        projectId: z.string().uuid(),
        deploymentId: z.string().uuid(),
        expected: z.string().uuid().nullable(),
        action: z.enum(["promote", "redeploy", "delete"]),
      })
      .parse(data),
  )
  .handler(async ({ context, data }) => {
    const { changeDeployment } = await import("./gitlab/deploy.server");
    return changeDeployment(context.userId, data);
  });
