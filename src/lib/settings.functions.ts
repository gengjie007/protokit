import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const currentUserIsAdmin = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { isAdmin } = await import("./settings.server");
    return isAdmin(context.userId);
  });

export const gitlabSettingsGet = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { readGitlabSettings, isAdmin } = await import("./settings.server");
    const settings = await readGitlabSettings();
    return {
      callbackUrl: settings.callbackUrls[0] ?? "",
      instanceUrl: settings.instanceUrl ?? "",
      appId: settings.appId ?? "",
      hasAppSecret: Boolean(settings.appSecretCiphertext),
      isAdmin: await isAdmin(context.userId),
    };
  });

/** 保存全局 GitLab 应用信息（实例地址 / 应用 ID / 应用密钥）。 */
export const gitlabAppSave = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    z
      .object({
        instanceUrl: z.string().trim().min(1).max(300),
        appId: z.string().trim().min(1).max(300),
        appSecret: z.string().trim().max(500).optional(),
      })
      .parse(data),
  )
  .handler(async ({ context, data }) => {
    const { writeGitlabApp } = await import("./settings.server");
    return writeGitlabApp(context.userId, data);
  });


export const gitlabSettingsSave = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    z
      .object({
        callbackUrl: z.string().trim().min(1).max(500),
      })
      .parse(data),
  )
  .handler(async ({ context, data }) => {
    const { writeGitlabSettings } = await import("./settings.server");
    return writeGitlabSettings(context.userId, data);
  });

/** 校验配置的回调地址与 OAuth 实际使用的 redirect_uri 是否一致。 */
export const gitlabSettingsValidate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async () => {
    const {
      readGitlabSettings,
      normalizeUrl,
      validateCallbackUrl,
      analyzeRedirectUriMismatch,
    } = await import("./settings.server");
    const { redirectUri } = await import("./gitlab/api.server");
    const { currentOrigin } = await import("./gitlab/origin.server");

    const origin = currentOrigin();
    const settings = await readGitlabSettings();
    const configured = settings.callbackUrls[0] ?? "";
    const effective = normalizeUrl(await redirectUri(origin));

    const issues: string[] = [];
    const nextSteps: string[] = [];

    if (!configured) {
      issues.push("尚未配置回调地址");
      nextSteps.push(
        `请在上方输入框填入本站 OAuth 回调地址，建议为：${effective}` +
          `，并同步把 GitLab 应用 Callback URL 也填成该地址。`,
      );
    } else {
      const problem = validateCallbackUrl(configured);
      if (problem) {
        issues.push(`「${configured}」${problem}`);
        nextSteps.push("请在本站设置页重新输入合法的 http(s) 回调地址");
      } else if (normalizeUrl(configured) !== effective) {
        const analysis = analyzeRedirectUriMismatch(configured, effective);
        issues.push(...analysis.issues);
        nextSteps.push(...analysis.nextSteps);
      }
    }

    return {
      origin,
      configuredRedirectUri: configured,
      effectiveRedirectUri: effective,
      issues,
      nextSteps,
      ok: issues.length === 0,
    };
  });

/** 测试全局 GitLab 应用配置是否可用。 */
export const gitlabAppTest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) =>
    z
      .object({
        instanceUrl: z.string().trim().optional(),
        appId: z.string().trim().optional(),
        appSecret: z.string().trim().optional(),
      })
      .parse(data),
  )
  .handler(async ({ context, data }) => {
    const { testGitlabApp } = await import("./settings.server");
    return testGitlabApp(context.userId, data);
  });
