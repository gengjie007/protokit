import { defineTool } from "@lovable.dev/mcp-js";
import { supabaseForUser } from "../supabase";

export default defineTool({
  name: "list_projects",
  title: "List prototype projects",
  description:
    "List the signed-in user's prototype projects, including their preview path and whether a version is deployed.",
  inputSchema: {},
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  handler: async (_input, ctx) => {
    if (!ctx.isAuthenticated()) {
      return { content: [{ type: "text", text: "Not authenticated" }], isError: true };
    }
    const supabase = supabaseForUser(ctx);
    const { data, error } = await supabase
      .from("projects")
      .select("id, name, slug, current_deployment_id, created_at, updated_at")
      .order("updated_at", { ascending: false });
    if (error) return { content: [{ type: "text", text: error.message }], isError: true };

    const projects = (data ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      slug: p.slug,
      previewPath: `/p/${p.slug}/`,
      deployed: Boolean(p.current_deployment_id),
      updatedAt: p.updated_at,
    }));
    return {
      content: [{ type: "text", text: JSON.stringify(projects, null, 2) }],
      structuredContent: { projects },
    };
  },
});
