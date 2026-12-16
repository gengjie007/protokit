import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  CheckCircle2,
  CircleAlert,
  Clock,
  Copy,
  Ellipsis,
  ExternalLink,
  GitBranch,
  Loader2,
  Moon,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { manageDeployment } from "@/lib/gitlab.functions";
import { formatBytes } from "@/lib/mime";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "./ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "./ui/sheet";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogHeader,
  AlertDialogDescription,
  AlertDialogCancel,
  AlertDialogFooter,
} from "./ui/alert-dialog";

type Tables = Database["public"]["Tables"];
type Deployment = Tables["deployments"]["Row"];
type Project = Tables["projects"]["Row"];
const labels = {
  promote: "切换到生产环境",
  redeploy: "重新部署",
  delete: "删除部署",
};
type Operation = {
  action: keyof typeof labels;
  row: Deployment;
  expected: string | null;
};
const pageSize = 20;
const statuses: Record<string, string> = {
  running: "运行中",
  paused: "已休眠",
  unavailable: "暂时不可用",
  missing: "实例已失效",
  waking: "唤醒中",
  ready: "已就绪",
  failed: "部署失败",
  queued: "排队中",
  building: "构建中",
  stopped: "已停止",
  uploading: "上传中",
};

function Status({ row }: { row: Deployment }) {
  const state =
    row.status === "ready" || row.status === "stopped"
      ? row.runtime_state || row.status
      : row.status;
  const [Icon, tone] =
    state === "paused"
      ? ([Moon, "text-muted-foreground"] as const)
      : ["running", "ready"].includes(state)
        ? ([CheckCircle2, "text-emerald-600 dark:text-emerald-400"] as const)
        : ["waking", "building", "uploading"].includes(state)
          ? ([Loader2, "animate-spin text-primary"] as const)
          : ["queued", "stopped"].includes(state)
            ? ([Clock, "text-muted-foreground"] as const)
            : ([CircleAlert, "text-destructive"] as const);
  return (
    <span
      className="inline-flex items-center gap-2 whitespace-nowrap"
      title={row.error_message ?? undefined}
    >
      <Icon className={"size-4 " + tone} />
      {statuses[state] ?? state}
    </span>
  );
}

function Entry({ path, label }: { path: string; label: string }) {
  async function copy() {
    const url = new URL(path, window.location.origin).href;
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(url);
      else {
        const field = document.createElement("textarea");
        field.value = url;
        document.body.append(field);
        field.select();
        const ok = document.execCommand("copy");
        field.remove();
        if (!ok) throw new Error();
      }
      toast.success("访问地址已复制");
    } catch {
      window.prompt("请复制访问地址", url);
    }
  }
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <a
        className="inline-flex min-w-0 items-center gap-1 text-primary hover:underline"
        href={path}
        target="_blank"
        rel="noreferrer"
      >
        <span className="truncate">{label}</span>
        <ExternalLink className="size-3.5 shrink-0" />
      </a>
      <button
        title="复制访问地址"
        aria-label={"复制 " + label}
        onClick={copy}
        className="text-muted-foreground hover:text-foreground"
      >
        <Copy className="size-3.5" />
      </button>
    </span>
  );
}

export function DeploymentHistory({ project }: { project: Project }) {
  const [page, setPage] = useState(0);
  const [detail, setDetail] = useState<Deployment | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const query = useQueryClient();
  const manage = useServerFn(manageDeployment);
  const current = project.current_deployment_id;
  const production = "/p/" + project.slug + "/";
  const link = (row: Deployment) => "/v/" + project.slug + "/" + row.id + "/";
  const history = useQuery({
    queryKey: ["deployments", project.id, page, current],
    refetchInterval: 10000,
    queryFn: async () => {
      const { data, count, error } = await supabase
        .from("deployments")
        .select("*", { count: "exact" })
        .eq("project_id", project.id)
        .order("version", { ascending: false })
        .range(page * pageSize, page * pageSize + pageSize - 1);
      if (error) throw error;
      let live = data.find((d) => d.id === current);
      if (!live && current) {
        const res = await supabase
          .from("deployments")
          .select("*")
          .eq("project_id", project.id)
          .eq("id", current)
          .maybeSingle();
        if (res.error) throw res.error;
        live = res.data ?? undefined;
      }
      return { rows: data, total: count ?? 0, live };
    },
  });
  const change = useMutation({
    mutationFn: ({ action, row, expected }: Operation) =>
      manage({
        data: {
          action,
          deploymentId: row.id,
          projectId: project.id,
          expected,
        },
      }),
    onSuccess: (result, { action }) => {
      toast.success(
        action === "redeploy"
          ? "已创建预览版本 v" + result.version
          : action === "delete"
            ? "已删除部署"
            : "已切换生产版本",
      );
      setPage(0);
    },
    onError: (error) => toast.error(error.message || "操作失败，请刷新后重试"),
    onSettled: () => {
      setOperation(null);
      for (const queryKey of [
        ["project", project.id],
        ["deployments", project.id],
        ["projects"],
      ])
        void query.invalidateQueries({ queryKey });
    },
  });
  const { rows = [], live, total = 0 } = history.data ?? {};
  const selected =
    rows.find((d) => d.id === detail?.id) ??
    (detail && live?.id === detail.id ? live : detail);
  const canVisit = (d: Deployment) =>
    d.status === "ready" && d.runtime_state !== "missing";
  const branch = (d: Deployment) =>
    d.source === "gitlab" ? d.source_branch || "未知分支" : "手动上传";
  const grid =
    "grid grid-cols-[100px_minmax(160px,1fr)_145px_130px_155px_100px] items-center gap-3 px-5";
  const table = (data: Deployment[], pinned = false) => (
    <div className="overflow-x-auto">
      <div className="min-w-[910px] text-sm">
        <div className={grid + " border-b py-3 text-xs text-muted-foreground"}>
          <span>环境</span>
          <span>分支 / 提交</span>
          <span>访问入口</span>
          <span>部署状态</span>
          <span>部署时间</span>
          <span className="text-right">操作</span>
        </div>
        {data.map((row) => {
          const prod = row.id === current;
          const busy = ["queued", "building", "uploading"].includes(row.status);
          const unbound =
            row.source === "gitlab" &&
            (row.source_repo !== null
              ? project.gitlab_project_id !== row.source_repo
              : project.site_type === "fullstack");
          const ask = (action: Operation["action"]) =>
            setOperation({ row, action, expected: current });
          const Source = row.source === "gitlab" ? GitBranch : Upload;
          return (
            <div
              key={row.id}
              className={
                grid + " relative border-b py-4 last:border-0 hover:bg-muted/30"
              }
            >
              {prod && (
                <i className="absolute inset-y-3 left-0 w-1 rounded-r bg-blue-500" />
              )}
              <span
                className={
                  "w-fit rounded-full px-2.5 py-1 text-xs " +
                  (prod
                    ? "bg-blue-500/10 text-blue-700 dark:text-blue-300"
                    : "bg-muted text-muted-foreground")
                }
              >
                {prod ? "生产环境" : "预览环境"}
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Source className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate" title={branch(row)}>
                    {branch(row)}
                  </span>
                  <code className="text-xs text-muted-foreground">
                    {row.commit_sha?.slice(0, 8)}
                  </code>
                </div>
                <div
                  className="mt-1 truncate text-xs text-muted-foreground"
                  title={[row.commit_message, row.triggered_by]
                    .filter(Boolean)
                    .join(" · ")}
                >
                  {row.redeployed_from &&
                    "来自 v" + row.redeployed_from + " · "}
                  {row.commit_message ||
                    (row.source === "upload"
                      ? row.file_count +
                        " 个文件 · " +
                        formatBytes(row.total_size)
                      : "GitLab")}
                  {row.triggered_by && " · " + row.triggered_by}
                </div>
              </div>
              {canVisit(row) ? (
                <Entry path={link(row)} label={"v" + row.version + " 访问"} />
              ) : (
                <span className="text-xs text-muted-foreground">
                  v{row.version} · 暂不可用
                </span>
              )}
              <Status row={row} />
              <time className="text-xs tabular-nums text-muted-foreground">
                {new Date(row.created_at).toLocaleString("zh-CN", {
                  hour12: false,
                })}
              </time>
              <div className="flex items-center justify-end">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setDetail(row)}
                >
                  详情
                </Button>
                {!pinned && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={"v" + row.version + " 更多操作"}
                      >
                        <Ellipsis />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {!prod && (
                        <DropdownMenuItem
                          disabled={!canVisit(row)}
                          onSelect={() => ask("promote")}
                        >
                          切换到生产环境
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        disabled={
                          busy ||
                          unbound ||
                          (!row.source_repo && row.status !== "ready")
                        }
                        onSelect={() => ask("redeploy")}
                      >
                        {unbound
                          ? "请先绑定原仓库"
                          : !row.source_repo && row.status === "failed"
                            ? "原文件缺失，请重新上传"
                            : "重新部署"}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        disabled={prod || busy}
                        onSelect={() => ask("delete")}
                      >
                        {prod ? "生产版本不可删除" : "删除部署"}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
              {row.error_message && (
                <p className="col-span-full break-all text-xs text-destructive">
                  {row.error_message}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
  const empty = history.isError
    ? "部署记录加载失败，请刷新重试"
    : history.isPending
      ? "正在加载…"
      : null;
  return (
    <div className="mt-8 space-y-6">
      <section className="overflow-hidden rounded-xl border bg-card">
        <h2 className="flex items-center justify-between border-b bg-muted/40 px-5 py-3 text-sm font-semibold">
          生产环境
          <span className="text-xs font-normal text-muted-foreground">
            {project.gitlab_project_id && project.webhook_id
              ? "GitLab 自动部署已开启"
              : "未开启自动部署"}
          </span>
        </h2>
        <div className="flex flex-wrap items-center gap-3 border-b px-5 py-4 text-sm">
          生产地址
          <Entry
            path={production}
            label={
              typeof window === "undefined"
                ? production
                : location.origin + production
            }
          />
        </div>
        {live ? (
          table([live], true)
        ) : (
          <p className="p-5 text-sm text-muted-foreground">
            {empty ?? "暂无生产版本"}
          </p>
        )}
      </section>
      <section className="overflow-hidden rounded-xl border bg-card">
        <h2 className="border-b bg-muted/40 px-5 py-3 text-sm font-semibold">
          所有部署记录{" "}
          <span className="ml-2 font-normal text-muted-foreground">
            {total}
          </span>
        </h2>
        {rows.length ? (
          table(rows)
        ) : (
          <p className="p-5 text-sm text-muted-foreground">
            {empty ?? "暂无部署记录"}
          </p>
        )}
        {(total > pageSize || page > 0) && (
          <div className="flex items-center justify-end gap-3 border-t px-5 py-3 text-sm">
            <Button
              variant="outline"
              size="sm"
              disabled={!page}
              onClick={() => setPage(page - 1)}
            >
              上一页
            </Button>
            第 {page + 1} 页
            <Button
              variant="outline"
              size="sm"
              disabled={(page + 1) * pageSize >= total}
              onClick={() => setPage(page + 1)}
            >
              下一页
            </Button>
          </div>
        )}
      </section>
      <Sheet
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) setDetail(null);
        }}
      >
        <SheetContent className="overflow-y-auto">
          <SheetHeader>
            <SheetTitle>部署详情 · v{selected?.version}</SheetTitle>
            <SheetDescription>{project.name}</SheetDescription>
          </SheetHeader>
          {selected && (
            <div className="mt-6 space-y-5 text-sm">
              <Status row={selected} />
              {canVisit(selected) && (
                <div>
                  <Entry path={link(selected)} label="访问此版本" />
                </div>
              )}
              {Object.entries({
                环境: selected.id === current ? "生产环境" : "预览环境",
                来源: selected.source === "gitlab" ? "GitLab" : "ZIP",
                分支: branch(selected),
                沙箱状态: selected.runtime_state
                  ? statuses[selected.runtime_state]
                  : null,
                提交: selected.commit_sha,
                提交描述: selected.commit_message,
                提交人: selected.triggered_by,
                部署时间: new Date(selected.created_at).toLocaleString("zh-CN"),
                重新部署来源:
                  selected.redeployed_from && "v" + selected.redeployed_from,
                错误摘要: selected.error_message,
              }).map(
                ([key, value]) =>
                  value && (
                    <div key={key}>
                      <div className="mb-1 text-xs text-muted-foreground">
                        {key}
                      </div>
                      <div className="break-all">{value}</div>
                    </div>
                  ),
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>
      <AlertDialog
        open={!!operation}
        onOpenChange={(open) => {
          if (!open && !change.isPending) setOperation(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {operation && labels[operation.action]} · v
              {operation?.row.version}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {operation?.action === "delete"
                ? "该版本的访问链接将失效，对应资源会被释放。此操作不可撤销。"
                : operation?.action === "promote"
                  ? "确认版本可访问后，生产地址将指向此版本。原生产版本保留为预览环境。"
                  : (operation?.row.source_repo
                      ? "按原提交重新构建"
                      : "使用原版本保留的文件") +
                    "，生成新的预览版本，不影响当前生产环境。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={change.isPending}>
              取消
            </AlertDialogCancel>
            <Button
              variant={
                operation?.action === "delete" ? "destructive" : "default"
              }
              disabled={change.isPending}
              onClick={() => operation && change.mutate(operation)}
            >
              {change.isPending
                ? "处理中…"
                : operation && labels[operation.action]}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
