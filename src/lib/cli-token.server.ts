import { createHash, randomBytes } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { SupabaseClient } from "@supabase/supabase-js";
export const db = () => supabaseAdmin as SupabaseClient;
export const digest = (s: string | Uint8Array) =>
  createHash("sha256").update(s).digest("hex");
export const fields =
  "id,name,scopes,projects,created_at,expires_at,last_used_at,revoked_at";
export async function issue(
  user_id: string,
  input: {
    name: string;
    scopes: string[];
    projects: string[] | null;
    expires_at: string;
  },
) {
  if (Date.parse(input.expires_at) <= Date.now()) throw Error("请选择未来时间");
  if (input.projects) {
    const { data, error } = await db()
      .from("projects")
      .select("id")
      .eq("user_id", user_id)
      .in("id", input.projects);
    if (error || data.length !== input.projects.length)
      throw Error("项目不可用");
  }
  const token = "pkt_" + randomBytes(32).toString("hex");
  const { error } = await db()
    .from("cli_tokens")
    .insert({ ...input, user_id, digest: digest(token) });
  if (error) throw Error("创建令牌失败");
  return token;
}
