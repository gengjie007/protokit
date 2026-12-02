import { getRequest } from "@tanstack/react-start/server";

/** 当前站点对外地址（用于 OAuth 回调与 Webhook 地址）。 */
export function currentOrigin(): string {
  const override = process.env["PUBLIC_SITE_URL"];
  if (override) return override.replace(/\/+$/, "");
  const request = getRequest();
  const url = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host");
  const forwardedProto = request.headers.get("x-forwarded-proto");
  const host = forwardedHost || url.host;
  const proto = forwardedProto || url.protocol.replace(":", "");
  return `${proto}://${host}`;
}

/**
 * Webhook 回调必须是 GitLab 可匿名访问的稳定地址。
 * 预览域名需要 Lovable 登录，GitLab 推送会被挡在登录页，因此优先使用已发布域名。
 */
export function webhookOrigin(): string {
  const override = process.env["PUBLIC_WEBHOOK_ORIGIN"];
  if (override) return override.replace(/\/+$/, "");
  return currentOrigin();
}
