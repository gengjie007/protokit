import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CheckCircle2,
  Circle,
  CircleAlert,
  Loader2,
  SkipForward,
  Square,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { formatBytes } from "@/lib/mime";
import { SheetHeader, SheetTitle, SheetDescription } from "./ui/sheet";
import { Input } from "./ui/input";

type Deployment = Database["public"]["Tables"]["deployments"]["Row"];
type Stage = {
  step: string;
  state: string;
  started_at: string | null;
  finished_at: string | null;
};
type Line = {
  seq: number;
  step: string;
  at: string;
  level: string;
  message: string;
};
type Detail = {
  deployment: Deployment;
  stages: Stage[];
  logs: Line[];
  first: number | null;
};
const names: Record<string, string> = {
  init: "初始化部署环境",
  fetch: "拉取代码",
  sandbox: "创建沙箱实例",
  install: "安装项目依赖",
  build: "构建项目",
  start: "启动应用",
  probe: "健康检查",
  publish: "发布部署版本",
  files: "获取并校验文件",
  upload: "上传文件",
};
const states: Record<string, [typeof Circle, string, string]> = {
  waiting: [Circle, "等待中", "text-muted-foreground"],
  running: [Loader2, "进行中", "text-blue-500 animate-spin"],
  success: [CheckCircle2, "成功", "text-emerald-600 dark:text-emerald-400"],
  failed: [CircleAlert, "失败", "text-destructive"],
  skipped: [SkipForward, "已跳过", "text-muted-foreground"],
  stopped: [Square, "已停止", "text-muted-foreground"],
};
const colors: Record<string, string> = {
  error: "text-red-600 dark:text-red-400",
  warn: "text-amber-700 dark:text-amber-400",
  success: "text-emerald-700 dark:text-emerald-400",
  stage: "text-primary font-semibold",
};
const busy = (status: string) =>
  ["queued", "building", "uploading"].includes(status);
function duration(start: string | null, end: string | null, running: boolean) {
  if (!start || (!end && !running)) return "—";
  const sec = Math.max(
    0,
    Math.floor(
      ((end ? Date.parse(end) : Date.now()) - Date.parse(start)) / 1000,
    ),
  );
  return sec < 1
    ? "< 1 秒"
    : (sec >= 60 ? Math.floor(sec / 60) + " 分 " : "") + (sec % 60) + " 秒";
}
function time(at: string) {
  const date = new Date(at);
  return (
    date.toTimeString().slice(0, 8) +
    "." +
    String(date.getMilliseconds()).padStart(3, "0")
  );
}
function useDetail(id: string) {
  const [detail, set] = useState<Detail>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>,
      logs: Line[] = [];
    async function refresh() {
      try {
        let data: Detail;
        do {
          const result = await supabase
            .rpc("deployment_detail", {
              p_id: id,
              p_after: logs.at(-1)?.seq ?? 0,
            })
            .abortSignal(controller.signal);
          if (controller.signal.aborted) return;
          if (result.error) throw result.error;
          if (!result.data) {
            set(undefined);
            setError("版本已删除或没有访问权限");
            return;
          }
          data = result.data as unknown as Detail;
          logs = logs
            .filter((line) => data.first !== null && line.seq >= data.first)
            .concat(data.logs);
        } while (data.logs.length === 500);
        set({ ...data, logs });
        setError("");
        if (!busy(data.deployment.status)) return;
      } catch {
        if (controller.signal.aborted) return;
        setError("日志读取失败，正在重试");
      }
      timer = setTimeout(refresh, 3000);
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [id]);
  return { detail, error };
}

export function DeploymentDetail({
  initial,
  production,
  projectName,
  statuses,
  entry,
}: {
  initial: Deployment;
  production: boolean;
  projectName: string;
  statuses: Record<string, string>;
  entry: (d: Deployment) => ReactNode;
}) {
  const { detail, error } = useDetail(initial.id);
  const row = detail?.deployment ?? initial;
  const stages = detail?.stages ?? [];
  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  const [errorsOnly, setErrors] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const failure = stages.find((s) => s.state === "failed")?.step;
  useEffect(() => {
    if (failure) setFilter(failure);
  }, [failure]);
  const lines = (detail?.logs ?? []).filter(
    (l) =>
      (!filter || l.step === filter) &&
      (!errorsOnly || l.level === "error") &&
      l.message.toLowerCase().includes(query.trim().toLowerCase()),
  );
  useEffect(() => {
    if (box.current && follow.current)
      box.current.scrollTop = box.current.scrollHeight;
  }, [detail, filter, query, errorsOnly]);
  const date = (value: string | null) =>
    value ? new Date(value).toLocaleString("zh-CN") : "—";
  const link = entry(row);
  const source = row.source === "gitlab" ? "GitLab" : "ZIP";
  const legacy = detail && !row.started_at && !stages.length;
  return (
    <div className="min-w-0 space-y-6 text-sm">
      <SheetHeader className="text-left">
        <div className="flex items-center gap-2">
          <span className="rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
            {production ? "生产环境" : "预览环境"}
          </span>
          <span className="truncate text-muted-foreground">{projectName}</span>
        </div>
        <SheetTitle className="pt-2 text-xl">
          部署详情 · v{row.version}
        </SheetTitle>
        <SheetDescription className="break-all font-mono text-xs">
          部署 ID · {row.id}
        </SheetDescription>
        {link && <div className="min-w-0 text-xs">{link}</div>}
      </SheetHeader>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          [
            "仓库",
            row.repo_path ??
              (row.source_repo
                ? "GitLab #" + row.source_repo
                : source === "ZIP"
                  ? "手动上传"
                  : "—"),
            source,
          ],
          [
            "分支及提交",
            [row.source_branch, row.commit_sha?.slice(0, 8)]
              .filter(Boolean)
              .join(" · ") || "—",
            row.commit_message,
          ],
          [
            "部署状态",
            row.status === "ready"
              ? "部署成功"
              : (statuses[row.status] ?? row.status),
            row.runtime_state
              ? "沙箱 · " + (statuses[row.runtime_state] ?? row.runtime_state)
              : null,
          ],
          [
            "持续时间",
            duration(row.started_at, row.finished_at, busy(row.status)),
            date(row.created_at),
          ],
        ].map(([label, value, sub]) => (
          <div key={label} className="min-w-0 rounded-xl border bg-card p-3.5">
            <div className="text-xs text-muted-foreground">{label}</div>
            <div className="mt-2 break-all font-semibold">{value}</div>
            <div
              title={sub ?? ""}
              className="mt-1 truncate text-xs text-muted-foreground"
            >
              {sub}
            </div>
          </div>
        ))}
      </div>
      {row.error_message && (
        <div className="whitespace-pre-wrap break-all rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-destructive">
          错误摘要 · {row.error_message}
        </div>
      )}
      <details>
        <summary className="cursor-pointer font-medium">更多信息</summary>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg bg-muted/40 p-4">
          {Object.entries({
            提交: row.commit_sha,
            提交描述: row.commit_message,
            提交人: row.triggered_by,
            来源: source,
            开始时间: date(row.started_at),
            结束时间: date(row.finished_at),
            文件数量: row.file_count || "—",
            部署大小: row.total_size ? formatBytes(row.total_size) : "—",
            重新部署来源: row.redeployed_from
              ? "v" + row.redeployed_from
              : null,
          }).map(
            ([key, v]) =>
              v != null && (
                <div className="contents" key={key}>
                  <dt className="text-muted-foreground">{key}</dt>
                  <dd className="break-all">{v}</dd>
                </div>
              ),
          )}
        </dl>
      </details>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <section className="space-y-2 border-t pt-5">
        <h3 className="mb-3 font-semibold">部署过程</h3>
        {stages.map((s) => {
          const [Icon, label, tone] = states[s.state] ?? states["waiting"]!;
          return (
            <button
              type="button"
              key={s.step}
              aria-pressed={filter === s.step}
              className={
                "flex w-full items-center gap-2 rounded-lg border px-3 py-2.5 text-left hover:bg-muted " +
                (s.state === "failed"
                  ? "border-destructive/50 bg-destructive/5"
                  : "aria-pressed:border-primary aria-pressed:bg-primary/5")
              }
              onClick={() => {
                setQuery("");
                setErrors(false);
                setFilter(s.step);
                follow.current = true;
                box.current?.scrollIntoView({ block: "nearest" });
              }}
            >
              <Icon className={"size-4 shrink-0 " + tone} />
              <span className={s.state === "failed" ? "text-destructive" : ""}>
                {names[s.step]}
              </span>
              <span className="ml-auto text-xs text-muted-foreground">
                {label}
              </span>
              <span className="w-20 text-right text-xs tabular-nums">
                {s.state === "skipped"
                  ? "—"
                  : duration(
                      s.started_at,
                      s.finished_at,
                      s.state === "running",
                    )}
              </span>
            </button>
          );
        })}
        {!stages.length && (
          <p className="text-muted-foreground">
            {detail ? "暂无阶段记录" : error ? "—" : "加载中…"}
          </p>
        )}
      </section>
      <section className="space-y-3">
        <h3 className="font-semibold">日志明细</h3>
        {legacy ? (
          <p className="text-muted-foreground">该版本部署时尚未开启日志采集</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <Input
                className="min-w-32 flex-1"
                placeholder="搜索日志…"
                aria-label="搜索日志"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <select
                className="h-9 rounded-md border bg-background px-2 text-xs"
                aria-label="筛选阶段"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="">全部阶段</option>
                {stages.map((s) => (
                  <option key={s.step} value={s.step}>
                    {names[s.step]}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={errorsOnly}
                  onChange={(e) => setErrors(e.target.checked)}
                />
                仅看错误
              </label>
            </div>
            {row.logs_truncated && (
              <p className="text-xs text-muted-foreground">
                日志已截断，仅保留最近的输出。
              </p>
            )}
            <div
              ref={box}
              onScroll={(e) => {
                const el = e.currentTarget;
                follow.current =
                  el.scrollHeight - el.scrollTop - el.clientHeight < 28;
              }}
              className="max-h-[48vh] min-h-28 overflow-y-auto rounded-xl border bg-muted/30 p-3 font-mono text-xs leading-6"
            >
              {lines.map((line, i) => (
                <div
                  key={line.seq}
                  className="flex gap-2 [content-visibility:auto] [contain-intrinsic-size:auto_24px]"
                >
                  <span className="w-8 shrink-0 select-none text-right text-muted-foreground">
                    {i + 1}
                  </span>
                  <div className="min-w-0 whitespace-pre-wrap break-all">
                    <time className="text-indigo-600 dark:text-indigo-300">
                      {time(line.at)}
                    </time>{" "}
                    <span className="text-muted-foreground">
                      [{names[line.step]}]
                    </span>{" "}
                    <span className={colors[line.level]}>{line.message}</span>
                  </div>
                </div>
              ))}
              {!lines.length && (
                <p className="text-muted-foreground">
                  {!detail
                    ? "等待日志数据…"
                    : detail.logs.length
                      ? "没有匹配的日志"
                      : "暂无日志"}
                </p>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
