import { defineTool } from "@lovable.dev/mcp-js";
import { z } from "zod";
import { supabaseForUser } from "../supabase";

export default defineTool({
  name: "list_deployments",
  title: "List project deployments",
  description: "List the deployed versions of one of the signed-in user's prototype projects.",
  inputSchema: {
    project_id: z.string().uuid().describe("The project id returned by list_projects."),
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  handler: async ({ project_id }, ctx) => {
    if (!ctx.isAuthenticated()) {
      return { content: [{ type: "text", text: "Not authenticated" }], isError: true };
    }
    const supabase = supabaseForUser(ctx);
    const { data, error } = await supabase
      .from("deployments")
      .select("id, version, status, file_count, total_size, created_at")
      .eq("project_id", project_id)
      .order("version", { ascending: false });
    if (error) return { content: [{ type: "text", text: error.message }], isError: true };

    const deployments = data ?? [];
    return {
      content: [{ type: "text", text: JSON.stringify(deployments, null, 2) }],
      structuredContent: { deployments },
    };
  },
});
