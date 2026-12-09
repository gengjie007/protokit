const pending = new Map<string, Promise<boolean>>();

async function probe(origin: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  do {
    try {
      const response = await fetch(new URL("/", origin), {
        redirect: "manual",
        signal: AbortSignal.timeout(
          Math.max(1, Math.min(3_000, deadline - Date.now())),
        ),
      });
      await response.body?.cancel();
      if (response.status >= 200 && response.status < 400) return true;
      if (![403, 408, 425, 429, 500, 502, 503, 504].includes(response.status))
        return false;
    } catch {
      // A waking sandbox can temporarily refuse or time out the connection.
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(750, remaining)),
    );
  } while (Date.now() < deadline);
  return false;
}

export function waitForSandboxPreview(
  origin: string,
  timeoutMs = 25_000,
): Promise<boolean> {
  const existing = pending.get(origin);
  if (existing) return existing;
  const result = probe(origin, timeoutMs).finally(() => pending.delete(origin));
  pending.set(origin, result);
  return result;
}

export async function sandboxPreviewResponse(target: URL): Promise<Response> {
  if (await waitForSandboxPreview(target.origin)) {
    return new Response(null, {
      status: 302,
      headers: { location: target.href, "cache-control": "no-store" },
    });
  }
  return new Response(
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="2"><title>正在准备网站</title><style>html{color-scheme:light dark}body{font:16px/1.7 system-ui;min-height:90vh;display:grid;place-items:center;margin:0;padding:24px;box-sizing:border-box}main{max-width:28rem;text-align:center}h1{font-size:22px}p{opacity:.7}a{color:inherit}</style></head><body><main><h1>网站正在唤醒</h1><p>首次打开需要一点时间，准备就绪后将自动进入。</p><a href="">立即重试</a></main></body></html>`,
    {
      status: 503,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": "2",
      },
    },
  );
}
