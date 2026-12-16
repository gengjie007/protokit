const pending = new Map<string, Promise<boolean>>();

async function probe(origin: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const runner = process.env["RUNNER_WAKE_ORIGIN"];
  const secret = process.env["RUNNER_CONTROL_SECRET"];
  const id = /^3000-([a-z0-9-]+)\./.exec(new URL(origin).hostname)?.[1];
  let attempts = 0;
  let nextWake = 0;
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
    // Keep warm requests on the fast path. Only ask the private Runner after a failed probe.
    if (runner && secret && id && Date.now() >= nextWake && attempts < 3 && deadline - Date.now() > 1000) {
      attempts++;
      try {
        const result = await fetch(new URL("/wake/" + id, runner), {
          method: "POST",
          redirect: "error",
          headers: { authorization: "Bearer " + secret },
          signal: AbortSignal.timeout(Math.max(1, deadline - Date.now() - 750)),
        });
        await result.body?.cancel();
        if (result.ok || result.status === 403 || result.status === 404) nextWake = Infinity;
        if (result.ok) continue;
      } catch {
        // The gateway can still resume the sandbox if Runner is unavailable.
      }
      // Allow time for snapshot upload or placement without blocking homepage probes.
      if (nextWake !== Infinity) nextWake = Date.now() + (attempts === 1 ? 2_000 : 5_000);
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
  timeoutMs = 30_000,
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
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>网站暂未就绪</title><style>html{color-scheme:light dark}body{font:16px/1.7 system-ui;min-height:90vh;display:grid;place-items:center;margin:0;padding:24px;box-sizing:border-box}main{max-width:28rem;text-align:center}h1{font-size:22px}p{opacity:.7}a{color:inherit}</style></head><body><main><h1>网站暂未就绪</h1><p>唤醒或连接网站失败。请稍后重试，若仍无法访问，请联系项目负责人检查部署状态。</p><a href="">立即重试</a></main></body></html>`,
    {
      status: 503,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}
