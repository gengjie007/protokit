import { defineTool } from "@lovable.dev/mcp-js";
import { z } from "zod";
import { supabaseForUser } from "../supabase";

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "app"
  );
}

export default defineTool({
  name: "create_project",
  title: "Create prototype project",
  description:
    "Create a new prototype project for the signed-in user. The static build zip is uploaded later in the app.",
  inputSchema: {
    name: z.string().trim().min(1).describe("Human readable project name."),
    slug: z
      .string()
      .trim()
      .optional()
      .describe("Optional URL identifier used in the preview path; derived from the name when omitted."),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  handler: async ({ name, slug }, ctx) => {
    if (!ctx.isAuthenticated()) {
      return { content: [{ type: "text", text: "Not authenticated" }], isError: true };
    }
    const supabase = supabaseForUser(ctx);
    const finalSlug = slugify(slug || name);
    const { data, error } = await supabase
      .from("projects")
      .insert({ user_id: ctx.getUserId(), name, slug: finalSlug })
      .select("id, name, slug")
      .single();

    if (error) {
      const message =
        error.code === "23505" ? `Slug "${finalSlug}" is already taken.` : error.message;
      return { content: [{ type: "text", text: message }], isError: true };
    }

    const project = { ...data, previewPath: `/p/${data.slug}/` };
    return {
      content: [{ type: "text", text: JSON.stringify(project, null, 2) }],
      structuredContent: { project },
    };
  },
});
