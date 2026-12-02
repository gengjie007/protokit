const prefix = "/api/public/supabase";

export async function proxySupabaseRequest(
  request: Request,
  upstreamUrl = process.env["SUPABASE_URL"],
  fetchUpstream: typeof fetch = fetch,
): Promise<Response> {
  const incoming = new URL(request.url);
  const path = incoming.pathname.slice(prefix.length);
  if (
    !/^\/(auth|rest|storage|functions)\/v1(?:\/|$)/.test(path) ||
    /^\/auth\/v1\/admin(?:\/|$)/i.test(decodeURIComponent(path))
  ) {
    return new Response(null, { status: 404 });
  }
  if (!upstreamUrl) return new Response(null, { status: 503 });

  const target = new URL(path + incoming.search, upstreamUrl);
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("cookie");
  headers.delete("content-length");
  const response = await fetchUpstream(target, {
    method: request.method,
    headers,
    body:
      request.method === "GET" || request.method === "HEAD"
        ? null
        : await request.arrayBuffer(),
    redirect: "manual",
  });
  return response;
}
