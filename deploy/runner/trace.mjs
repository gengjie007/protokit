import { randomUUID } from "node:crypto";

export function redact(line, secrets = []) {
  let text = String(line)
    .replace(/\x1b\[[0-9;?]*[a-z]/gi, "")
    .replace(/[\x00-\x08\x0b-\x1f]/g, "");
  for (const value of secrets) if (value) text = text.replaceAll(value, "***");
  return text
    .replace(/-----BEGIN .*PRIVATE KEY[\s\S]*/gi, "***")
    .replace(/([a-z][\w+.-]*:\/\/)[^/\s]*@/gi, "$1***@")
    .replace(
      /(?:authorization|cookie|password|passwd|token|secret|api[-_]?key|access[-_]?key|private[-_]?key|_auth|signature)["']?\s*[:= ].*/gi,
      "[已脱敏]",
    )
    .replace(
      /\b(?:bearer|basic)\s+\S+|(?:glpat-|gh[pousr]_|github_pat_|sk-|AKIA)[\w.-]+|eyJ[\w-]+\.[\w-]+\.[\w-]+/gi,
      "***",
    )
    .replace(/\b[A-Z_][A-Z_0-9]*=.*/g, "[已脱敏]");
}

export function createTrace(job, rpc) {
  const marker = randomUUID(),
    secrets = [],
    queue = [];
  let step = "init",
    closed = false,
    writing,
    dropped = false;
  const tails = new Map(),
    pem = new Set();
  function add(level, message) {
    if (closed) return;
    if (queue.length >= 4000) {
      queue.splice(
        queue.findIndex((e) => e.level !== "stage"),
        1,
      );
      dropped = true;
    }
    queue.push({ step, level, message, at: new Date().toISOString() });
    if (queue.length >= 100) void flush();
  }
  function flush() {
    if (writing) return writing;
    writing = (async () => {
      while (queue.length) {
        const events = queue.splice(0, 250);
        if (dropped) {
          events.unshift({
            ...events[0],
            level: "warn",
            message: "日志已截断，部分输出未保留",
          });
          dropped = false;
        }
        try {
          await rpc("append_deployment_trace", {
            p_id: job.deployment_id,
            p_lease: job.lease_id,
            p_events: events,
          });
        } catch {
          console.warn("Deployment log batch unavailable", job.deployment_id);
          dropped = true;
        }
      }
    })().finally(() => {
      writing = undefined;
    });
    return writing;
  }
  const timer = setInterval(flush, 800);
  function stage(key, label) {
    step = key;
    add("stage", label);
  }
  function line(channel, raw) {
    if (/-----BEGIN .*PRIVATE KEY/.test(raw)) pem.add(channel);
    if (pem.has(channel)) {
      if (/-----END .*PRIVATE KEY/.test(raw)) pem.delete(channel);
      return;
    }
    if (step === "install" && raw.trim() === marker) return stage("build", "依赖安装完成，开始构建");
    if (!raw.trim()) return;
    const text = redact(raw, secrets);
    add(
      /error|failed|fatal|out of memory|异常|失败/i.test(text)
        ? "error"
        : /warn|deprecated/i.test(text)
          ? "warn"
          : /success|completed|built in/i.test(text)
            ? "success"
            : "info",
      text,
    );
  }
  function drain() {
    const pending = [...tails];
    tails.clear();
    for (const [channel, tail] of pending)
      if (tail !== null) line(channel, tail);
  }
  function feed(channel, chunk) {
    if (closed) return;
    for (const part of String(chunk).split(/(\r|\n)/)) {
      const prev = tails.has(channel) ? tails.get(channel) : "";
      if (part === "\r" || part === "\n") {
        tails.delete(channel);
        if (prev !== null) line(channel, prev);
      } else if (prev !== null) {
        if (prev.length + part.length > 8192) {
          add("warn", "单行过长，已省略");
          tails.set(channel, null);
        } else tails.set(channel, prev + part);
      }
    }
  }
  return {
    marker,
    secrets,
    stage,
    feed,
    info: (message) => add("info", redact(message, secrets)),
    async close(error) {
      clearInterval(timer);
      drain();
      if (error) add("error", redact(error, secrets));
      closed = true;
      await flush();
      if (queue.length) await flush();
      secrets.length = 0;
    },
  };
}
