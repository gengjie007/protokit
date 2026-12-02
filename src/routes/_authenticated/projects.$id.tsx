import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { gitlabRollback } from "@/lib/gitlab.functions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { deployFiles } from "@/lib/deploy";
import { extractArchive, MAX_ARCHIVE_BYTES } from "@/lib/archive";
import { formatBytes } from "@/lib/mime";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { ArrowLeft, ExternalLink, Upload, Copy } from "lucide-react";
import { GitlabPanel } from "@/components/gitlab-panel";

export const Route = createFileRoute("/_authenticated/projects/$id")({
  head: () => ({
    meta: [
      { title: "项目详情 · Protokit" },
      { name: "description", content: "上传新的静态原型版本，查看部署历史与预览地址。" },
      { property: "og:title", content: "项目详情 · Protokit" },
      { property: "og:description", content: "上传新版本并管理原型预览。" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ProjectDetail,
});

function ProjectDetail() {
  const { id } = Route.useParams();
  const { user } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const project = useQuery({
    queryKey: ["project", id],
    refetchInterval: 10_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("projects").select("*").eq("id", id).single();
      if (error) throw error;
      return data;
    },
  });

  const fullstack = project.data?.site_type === "fullstack";
  const rollback = useServerFn(gitlabRollback);

  const deployments = useQuery({
    queryKey: ["deployments", id],
    refetchInterval: 10_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("deployments")
        .select("*")
        .eq("project_id", id)
        .order("version", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  const upload = useMutation({
    mutationFn: async (file: File) => {
      if (fullstack) throw new Error("全栈网站请绑定 GitLab 仓库");
      const files = await extractArchive(file);
      setProgress({ done: 0, total: files.length });
      return deployFiles({
        userId: user.id,
        projectId: id,
        files,
        onProgress: (done, total) => setProgress({ done, total }),
      });
    },
    onSuccess: () => {
      toast.success("部署完成，预览已更新");
      queryClient.invalidateQueries({ queryKey: ["project", id] });
      queryClient.invalidateQueries({ queryKey: ["deployments", id] });
      queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "部署失败"),
    onSettled: () => setProgress(null),
  });

  const activate = useMutation({
    mutationFn: async (deploymentId: string) => {
      if (fullstack) return rollback({ data: { projectId: id, deploymentId } });
      const { error } = await supabase
        .from("projects")
        .update({ current_deployment_id: deploymentId })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["deployments", id] });
      toast.success("已切换当前版本");
      queryClient.invalidateQueries({ queryKey: ["project", id] });
    },
    onError: () => toast.error("切换失败"),
  });

  const previewPath = project.data ? `/p/${project.data.slug}/` : "";
  const previewUrl =
    typeof window !== "undefined" && project.data ? `${window.location.origin}${previewPath}` : "";

  return (
    <main className="mx-auto max-w-5xl px-4 py-10">
      <Link
        to="/dashboard"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        返回项目列表
      </Link>

      <div className="mt-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {project.data?.name ?? "加载中…"}
          </h1>
          <div className="mt-2 flex items-center gap-2">
            <code className="rounded bg-secondary px-2 py-1 font-mono text-xs">{previewPath}</code>
            <button
              type="button"
              className="text-muted-foreground hover:text-primary"
              aria-label="复制预览地址"
              onClick={() => {
                navigator.clipboard.writeText(previewUrl);
                toast.success("预览地址已复制");
              }}
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        {project.data?.current_deployment_id ? (
          <Button variant="outline" asChild>
            <a href={previewPath} target="_blank" rel="noreferrer">
              <ExternalLink className="mr-1.5 h-4 w-4" />
              打开预览
            </a>
          </Button>
        ) : null}
      </div>

      {project.data && !fullstack ? <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const file = e.dataTransfer.files[0];
          if (file) upload.mutate(file);
        }}
        className={`mt-8 rounded-lg border border-dashed p-10 text-center transition-colors ${
          dragging ? "border-primary bg-primary/5" : "border-border"
        }`}
      >
        <Upload className="mx-auto h-7 w-7 text-muted-foreground" />
        <p className="mt-4 text-sm">
          拖入构建产物压缩包，或
          <button
            type="button"
            className="mx-1 text-primary underline-offset-4 hover:underline"
            onClick={() => inputRef.current?.click()}
          >
            选择文件
          </button>
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          支持 .zip、.tar、.tar.gz、.tgz；至少包含一个 HTML 页面，单包不超过{" "}
          {formatBytes(MAX_ARCHIVE_BYTES)}
        </p>
        <input
          ref={inputRef}
          type="file"
          accept=".zip,.tar,.tar.gz,.tgz"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) upload.mutate(file);
            e.target.value = "";
          }}
        />
        {progress ? (
          <div className="mx-auto mt-6 max-w-sm">
            <Progress value={(progress.done / progress.total) * 100} />
            <p className="mt-2 font-mono text-xs text-muted-foreground">
              上传中 {progress.done}/{progress.total}
            </p>
          </div>
        ) : null}
      </div> : null}

      {project.data && (fullstack || project.data.source === "gitlab") ? (
        <GitlabPanel
          fullstack={fullstack}
          projectId={id}
          gitlabProjectId={project.data.gitlab_project_id}
          gitlabPath={project.data.gitlab_path}
          gitlabBranch={project.data.gitlab_branch}
          onChanged={() => {
            queryClient.invalidateQueries({ queryKey: ["project", id] });
            queryClient.invalidateQueries({ queryKey: ["deployments", id] });
          }}
        />
      ) : null}

      <h2 className="mt-10 text-sm font-medium text-muted-foreground">部署历史</h2>
      <div className="mt-3 space-y-2">
        {!deployments.data?.length ? (
          <p className="text-sm text-muted-foreground">还没有部署记录。</p>
        ) : (
          deployments.data.map((d) => {
            const isCurrent = project.data?.current_deployment_id === d.id;
            return (
              <div
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3"
              >
                <div className="flex items-center gap-3">
                  <span className="font-mono text-sm">v{d.version}</span>
                  {isCurrent ? <Badge>当前</Badge> : null}
                  <Badge variant="outline">
                    {d.source === "gitlab" ? "GitLab" : "手动上传"}
                  </Badge>
                  {d.commit_sha ? (
                    <span className="font-mono text-xs text-muted-foreground">
                      {d.commit_sha.slice(0, 8)}
                    </span>
                  ) : null}
                  {d.commit_message ? (
                    <span className="max-w-[18rem] truncate text-xs text-muted-foreground">
                      {d.commit_message}
                      {d.triggered_by ? ` · ${d.triggered_by}` : ""}
                    </span>
                  ) : null}
                  {d.status === "failed" ? (
                    <span className="text-xs text-destructive">
                      失败{d.error_message ? `：${d.error_message}` : ""}
                    </span>
                  ) : null}
                  {d.status === "queued" ? <span className="text-xs text-muted-foreground">排队中</span> : null}
                  {d.status === "stopped" ? <span className="text-xs text-muted-foreground">已停止</span> : null}
                  {d.status === "building" ? (
                    <span className="text-xs text-primary">
                      构建中{d.error_message ? `：${d.error_message}` : fullstack ? "" : "：等待 GitLab CI 完成"}
                    </span>
                  ) : null}

                  {!fullstack ? <span className="text-xs text-muted-foreground">
                    {d.file_count} 个文件 · {formatBytes(d.total_size ?? 0)}
                  </span> : null}
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-muted-foreground">
                    {new Date(d.created_at).toLocaleString("zh-CN")}
                  </span>
                  {!isCurrent && d.status === "ready" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => activate.mutate(d.id)}
                      disabled={activate.isPending}
                    >
                      {fullstack ? "回退到此版本" : "设为当前"}
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </div>
    </main>
  );
}
