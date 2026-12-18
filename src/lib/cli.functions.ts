import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
export const tokens = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { db, fields } = await import("./cli-token.server");
    const { data, error } = await db()
      .from("cli_tokens")
      .select(fields)
      .eq("user_id", context.userId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false });
    if (error) throw Error("读取令牌失败，请检查数据库迁移");
    return data as unknown as {
      id: string;
      name: string;
      scopes: string[];
      projects: string[] | null;
      created_at: string;
      expires_at: string;
      last_used_at: string | null;
      revoked_at: string | null;
    }[];
  });
export const newToken = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) =>
    z
      .object({
        name: z.string().trim().min(1).max(80),
        expires_at: z.string().datetime(),
        scopes: z
          .array(z.enum(["read", "publish", "manage", "delete"]))
          .min(1)
          .max(4)
          .refine((s) => s.includes("read")),
        projects: z.array(z.string().uuid()).min(1).max(500).nullable(),
      })
      .parse(v),
  )
  .handler(async ({ context, data }) =>
    (await import("./cli-token.server")).issue(context.userId, data),
  );
export const revoke = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => z.string().uuid().parse(v))
  .handler(async ({ context, data }) => {
    const { db } = await import("./cli-token.server");
    const { error } = await db()
      .from("cli_tokens")
      .update({ revoked_at: new Date().toISOString() })
      .is("revoked_at", null)
      .eq("user_id", context.userId)
      .eq("id", data)
      .select("id")
      .single();
    if (error) throw Error("撤销失败");
    return true;
  });

export const deleteRevokedToken = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => z.string().uuid().parse(v))
  .handler(async ({ context, data }) => {
    const { db } = await import("./cli-token.server");
    const { error } = await db()
      .from("cli_tokens")
      .update({ deleted_at: new Date().toISOString() })
      .eq("user_id", context.userId)
      .eq("id", data)
      .not("revoked_at", "is", null)
      .is("deleted_at", null)
      .select("id")
      .single();
    if (error) throw Error("只能删除本人已撤销的令牌");
    return true;
  });
