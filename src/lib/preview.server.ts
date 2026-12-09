import { sandboxPreviewResponse } from "./sandbox-preview.server";
import { contentTypeFor } from "./mime";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

/**
 * 预览服务：按 slug 找到项目的当前版本，从存储中读取对应文件。
 * 找不到具体文件时回退到 index.html，以支持前端路由。
 */
export async function servePreview(
  slug: string,
  rawPath: string,
  search = "",
): Promise<Response> {
  const cleanSlug = slug.trim().toLowerCase();
  const requested = decodeURIComponent(rawPath || "").replace(/^\/+/, "");

  const { data: project } = await supabaseAdmin
    .from("projects")
    .select("id, current_deployment_id, site_type")
    .eq("slug", cleanSlug)
    .maybeSingle();

  if (!project?.current_deployment_id) {
    return notFound("该预览地址不存在，或项目还没有上传任何版本。");
  }

  if (project.site_type === "fullstack") {
    const { previewDomain, sandboxPreviewDomain } =
      await import("./gitlab/runner.server");
    const path = requested.split("/").map(encodeURIComponent).join("/");
    const sandboxDomain = sandboxPreviewDomain();
    let target: string;
    if (sandboxDomain) {
      const { data, error } = await supabaseAdmin.rpc(
        "runner_preview_sandbox",
        {
          p_id: project.current_deployment_id,
        },
      );
      if (error || !data || !/^[a-z0-9-]+$/.test(data))
        return notFound("全栈预览暂不可用。");
      target = `3000-${data}.${sandboxDomain}`;
      return sandboxPreviewResponse(new URL(`https://${target}/${path}${search}`));
    } else {
      target = `${project.current_deployment_id}.${previewDomain()}`;
    }
    return new Response(null, {
      status: 302,
      headers: {
        location: `https://${target}/${path}${search}`,
        "cache-control": "no-store",
      },
    });
  }

  const candidates = [
    requested,
    requested ? `${requested}/index.html` : "index.html",
    "index.html",
  ].filter((p, i, arr) => p && arr.indexOf(p) === i);

  for (const candidate of candidates) {
    const { data: file } = await supabaseAdmin
      .from("deployment_files")
      .select("storage_path, content_type")
      .eq("deployment_id", project.current_deployment_id)
      .eq("path", candidate)
      .maybeSingle();

    if (!file) continue;

    const { data: blob, error } = await supabaseAdmin.storage
      .from("prototypes")
      .download(file.storage_path);

    if (error || !blob) continue;

    const isEntry = /\.html?$/i.test(candidate);
    const body = await blob.arrayBuffer();
    const html = isEntry ? new TextDecoder().decode(body) : "";
    const content =
      html &&
      !/<link\b[^>]*\brel\s*=\s*["'](?:shortcut\s+)?icon\s*["']/i.test(html)
        ? html.replace(
            /<\/head\s*>/i,
            '<link rel="icon" href="/favicon.svg?v=2" type="image/svg+xml" sizes="any"></head>',
          )
        : body;
    return new Response(content, {
      headers: {
        "content-type": file.content_type || contentTypeFor(candidate),
        "cache-control": isEntry ? "no-cache" : "public, max-age=300",
        "x-content-type-options": "nosniff",
      },
    });
  }

  if (!requested) {
    const { data: files } = await supabaseAdmin
      .from("deployment_files")
      .select("path")
      .eq("deployment_id", project.current_deployment_id)
      .order("path");
    const pages =
      files
        ?.map((file) => file.path)
        .filter((path) => /\.html?$/i.test(path)) ?? [];
    if (pages.length) return pageList(pages);
  }

  return notFound("文件不存在。");
}

function pageList(pages: string[]) {
  const links = pages
    .map((path) => {
      const href = path.split("/").map(encodeURIComponent).join("/");
      const label = path.replace(
        /[&<>"']/g,
        (char) =>
          ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
          })[char]!,
      );
      return `<li><a href="${href}">${label}</a></li>`;
    })
    .join("");
  return new Response(
    `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>选择预览页面</title><link rel="icon" href="/favicon.svg?v=2" type="image/svg+xml" sizes="any"><style>body{font:16px system-ui;background:#12151a;color:#e6e9ef;max-width:720px;margin:10vh auto;padding:0 24px}a{color:#38d5bc}li{margin:12px 0}</style></head><body><h1>选择预览页面</h1><p>此版本没有 index.html，请选择要打开的页面：</p><ul>${links}</ul></body></html>`,
    {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-cache",
        "x-content-type-options": "nosniff",
      },
    },
  );
}

function notFound(message: string) {
  return new Response(
    `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>预览不可用</title><link rel="icon" href="/favicon.svg?v=2" type="image/svg+xml" sizes="any"></head>
     <body style="font-family:ui-monospace,monospace;background:#12151a;color:#e6e9ef;display:flex;min-height:100vh;align-items:center;justify-content:center">
     <div style="text-align:center"><h1 style="font-size:20px">预览不可用</h1><p style="color:#8b94a3">${message}</p></div>
     </body></html>`,
    { status: 404, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}
