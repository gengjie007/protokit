import { createFileRoute, Link } from "@tanstack/react-router";
import { DeploymentHistory } from "@/components/deployment-history";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { deployFiles } from "@/lib/deploy";
import { extractArchive, MAX_ARCHIVE_BYTES } from "@/lib/archive";
import { formatBytes } from "@/lib/mime";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import { ArrowLeft, Upload } from "lucide-react";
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

  return (
    <main className="mx-auto max-w-6xl px-4 py-10">
      <Link
        to="/dashboard"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        返回项目列表
      </Link>

      <h1 className="mt-6 text-2xl font-semibold tracking-tight">
        {project.data?.name ?? "加载中…"}
      </h1>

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

      {project.data && <DeploymentHistory key={id} project={project.data} />}
    </main>
  );
}
