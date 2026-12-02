import { auth, defineMcp } from "@lovable.dev/mcp-js";
import listProjectsTool from "./tools/list-projects";
import createProjectTool from "./tools/create-project";
import listDeploymentsTool from "./tools/list-deployments";
import renameProjectTool from "./tools/rename-project";

const projectRef = import.meta.env['VITE_SUPABASE_PROJECT_ID'] ?? "project-ref-unset";

export default defineMcp({
  name: "prototype-cloud",
  title: "Prototype Cloud",
  version: "0.1.0",
  instructions:
    "Tools for Prototype Cloud, a static prototype hosting app. Use `list_projects` to see the signed-in user's prototype projects and preview paths, `create_project` to add one, `rename_project` to rename it, and `list_deployments` to inspect its uploaded versions. Uploading the static build zip itself happens in the web app.",
  auth: auth.oauth.issuer({
    issuer: `https://${projectRef}.supabase.co/auth/v1`,
    acceptedAudiences: "authenticated",
  }),
  tools: [
    listProjectsTool,
    createProjectTool,
    renameProjectTool,
    listDeploymentsTool,
  ] as unknown as Parameters<typeof defineMcp>[0]["tools"],
});
