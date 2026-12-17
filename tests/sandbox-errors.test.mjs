import assert from "node:assert/strict";
import { test } from "node:test";
import { failureSummary as summarize } from "../deploy/runner/sandbox-errors.mjs";

const failureSummary = (stage, stderr) => summarize(stage, { stderr });

test("show the original build error before package manager wrappers", () => {
  const log = "./scripts/build.sh: line 9: pnpm: command not found\nELIFECYCLE Command failed with exit code 1";
  assert.match(failureSummary("构建失败", log), /scripts\/build.sh:9.*pnpm/);
  assert.match(failureSummary("启动失败", '"next start" does not work with "output: export" configuration'), /静态导出/);
  assert.match(failureSummary("构建失败", "Running TypeScript ...\nCommand was killed with SIGKILL"), /SIGKILL/);
});

test("keep diagnostic locations and codes without printing credentials or source", () => {
  const log = "\x1b[31m./src/page.tsx:14:8\x1b[0m\nType error: Type 'secret' is not assignable to type 'number'.\n> 14 | token = 'secret'";
  const message = failureSummary("构建失败", log);
  assert.match(message, /src\/page.tsx:14:8.*类型/);
  assert.doesNotMatch(message, /secret|token|\x1b/);
  assert.match(failureSummary("构建失败", "npm error code ERESOLVE"), /ERESOLVE/);
  assert.match(failureSummary("启动失败", "Error: listen EADDRINUSE"), /端口/);
  assert.doesNotMatch(failureSummary("启动失败", "Error: https://user:secret@example.com\nAuthorization: Bearer secret"), /secret|example/);
});

test("distinguish SDK failures without exposing exception messages or guessing OOM", () => {
  const stage = "沙箱构建失败";
  const disconnected = summarize(stage, new Error("socket hang up; https://user:secret@example.com"));
  assert.match(disconnected, /通信中断.*未收到退出码/);
  assert.doesNotMatch(disconnected, /secret|example/);
  assert.match(summarize(stage, new Error("deadline exceeded")), /超时/);
  const unknown = summarize(stage, new Error("Process exited without a result"));
  assert.match(unknown, /未收到沙箱命令退出码/);
  assert.doesNotMatch(unknown, /OOM|内存不足/);
  assert.doesNotMatch(summarize(stage, { exitCode: 1, message: "fetch failed" }), /未收到退出码/);
});
