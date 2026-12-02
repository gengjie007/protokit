import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { slugify, randomSuffix, deleteProject } from "@/lib/deploy";
import { gitlabCleanupBinding } from "@/lib/gitlab.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Plus, ExternalLink, Package, Upload, Trash2, Copy, FileArchive, GitBranch } from "lucide-react";


export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({
    meta: [
      { title: "我的项目 · Protokit" },
      { name: "description", content: "管理你上传的静态原型项目、部署版本与预览地址。" },
      { property: "og:title", content: "我的项目 · Protokit" },
      { property: "og:description", content: "管理静态原型项目与预览地址。" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Dashboard,
});

function Dashboard() {
  const { user } = Route.useRouteContext();
  const queryClient = useQueryClient();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const state = params.get("gitlab");
    if (!state) return;
    if (state === "connected") {
      toast.success("GitLab 账号已连接");
    } else {
      const msg = params.get("msg") ?? "未知错误";
      const usedRedirectUri = params.get("redirect_uri");
      toast.error(
        <div className="space-y-2">
          <p>GitLab 连接失败：{msg}</p>
          {usedRedirectUri ? (
            <div className="space-y-1 text-xs">
              <div className="flex items-center gap-1">
                <span>当前使用的 redirect_uri：</span>
                <button
                  type="button"
                  className="inline-flex items-center gap-0.5 text-primary hover:underline"
                  onClick={() => navigator.clipboard.writeText(usedRedirectUri)}
                >
                  <Copy className="h-3 w-3" /> 复制
                </button>
              </div>
              <code className="block break-all rounded bg-muted px-1.5 py-1">{usedRedirectUri}</code>
              <p className="text-muted-foreground">
                请确认它与 GitLab 应用（Preferences → Applications）中配置的 Callback URL
                完全一致，不一致时改 GitLab 侧或到本站「设置」页修改回调地址。
              </p>
            </div>
          ) : null}
        </div>,
        { duration: 20000 },
      );
    }
    window.history.replaceState({}, "", window.location.pathname);
  }, []);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const pilotOnly = import.meta.env["VITE_FULLSTACK_PILOT_ONLY"] === "1";
  const [siteType, setSiteType] = useState<"static" | "fullstack">("static");
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);
  const cleanupBinding = useServerFn(gitlabCleanupBinding);

  const remove = useMutation({
    mutationFn: async (id: string) => {
      // 删除前先自动解绑 GitLab（移除 webhook），失败不阻塞删除
      await cleanupBinding({ data: { projectId: id } }).catch(() => null);
      await deleteProject(id);
    },
    onSuccess: () => {
      toast.success("项目及其数据已删除");
      setPendingDelete(null);
      queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "删除失败"),
  });

  const projects = useQuery({
    queryKey: ["projects"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("projects")
        .select("*")
        .order("updated_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  const create = useMutation({
    mutationFn: async () => {
      const finalSlug = slugify(slug || name) || `app-${randomSuffix()}`;
      const { data, error } = await supabase
        .from("projects")
        .insert({ user_id: user.id, name: name.trim(), slug: finalSlug, site_type: siteType })
        .select()
        .single();
      if (error) {
        if (error.code === "23505") throw new Error("该地址标识已被占用，请换一个");
        throw error;
      }
      return data;
    },
    onSuccess: (project) => {
      toast.success(project.site_type === "fullstack" ? "项目已创建，请绑定 GitLab 仓库" : "项目已创建，请上传静态产物");
      setOpen(false);
      setName("");
      setSlug("");
      setSiteType("static");
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      navigate({ to: "/projects/$id", params: { id: project.id } });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "创建失败"),
  });

  return (
    <main className="mx-auto max-w-5xl px-4 py-10">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">我的项目</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {pilotOnly ? "上传 ZIP 发布静态网站。" : "静态网站上传 ZIP，全栈网站绑定自建 GitLab。"}
          </p>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button>
              <Plus className="mr-1.5 h-4 w-4" />
              新建项目
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>新建项目</DialogTitle>
              <DialogDescription>地址标识决定预览链接，创建后请保持稳定。</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="site-type">项目类型</Label>
                <Select
                  value={siteType}
                  onValueChange={(value) => setSiteType(value === "fullstack" ? "fullstack" : "static")}
                >
                  <SelectTrigger
                    id="site-type"
                    className="h-10 bg-background transition-colors hover:border-primary/50 data-[state=open]:border-primary/60 [&>svg]:transition-transform data-[state=open]:[&>svg]:rotate-180"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="w-(--radix-select-trigger-width) rounded-lg shadow-lg">
                    <SelectItem value="static" className="cursor-pointer rounded-md py-2">
                      <span className="flex items-center gap-2.5">
                        <FileArchive aria-hidden="true" className="size-4 shrink-0 text-primary" />
                        <span>静态网站 <span className="text-muted-foreground">· 上传 ZIP</span></span>
                      </span>
                    </SelectItem>
                    {!pilotOnly && (
                      <SelectItem value="fullstack" className="cursor-pointer rounded-md py-2">
                        <span className="flex items-center gap-2.5">
                          <GitBranch aria-hidden="true" className="size-4 shrink-0 text-primary" />
                          <span>全栈网站 <span className="text-muted-foreground">· 自建 GitLab</span></span>
                        </span>
                      </SelectItem>
                    )}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="name">项目名称</Label>
                <Input
                  id="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="营销官网原型"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="slug">地址标识</Label>
                <Input
                  id="slug"
                  className="font-mono"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder={slugify(name) || "my-prototype"}
                />
                <p className="font-mono text-xs text-muted-foreground">
                  /p/{slugify(slug || name) || "my-prototype"}/
                </p>
              </div>
            </div>
            <DialogFooter>
              <Button
                onClick={() => create.mutate()}
                disabled={!name.trim() || create.isPending}
              >
                创建
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      <div className="mt-8">
        {projects.isLoading ? (
          <p className="text-sm text-muted-foreground">加载中…</p>
        ) : !projects.data?.length ? (
          <div className="rounded-lg border border-dashed border-border p-12 text-center">
            <Package className="mx-auto h-8 w-8 text-muted-foreground" />
            <p className="mt-4 text-sm text-muted-foreground">还没有项目，先创建一个吧。</p>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {projects.data.map((p) => (
              <div
                key={p.id}
                className="relative rounded-lg border border-border bg-card p-4 transition-colors hover:border-primary/50"
              >
                <Link
                  to="/projects/$id"
                  params={{ id: p.id }}
                  className="absolute inset-0 rounded-lg"
                  aria-label={`打开 ${p.name}`}
                />
                <div className="flex items-start justify-between gap-3">
                  <span className="relative z-10 font-medium text-foreground">
                    {p.name}
                  </span>
                  <div className="relative z-10 flex items-center gap-2">
                    {p.current_deployment_id ? (
                      <a
                        href={`/p/${p.slug}/`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-muted-foreground hover:text-primary"
                        aria-label="打开预览"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <ExternalLink className="h-4 w-4" />
                      </a>
                    ) : null}
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-destructive"
                      aria-label={`删除 ${p.name}`}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setPendingDelete({ id: p.id, name: p.name });
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                <p className="mt-2 font-mono text-xs text-muted-foreground">/p/{p.slug}/</p>
                <p className="mt-3 text-xs text-muted-foreground">
                  {p.current_deployment_id ? "已部署" : "暂无可预览版本"} ·{" "}
                  {new Date(p.updated_at).toLocaleString("zh-CN")}
                </p>
                <Button
                  asChild
                  size="sm"
                  variant={p.current_deployment_id ? "outline" : "default"}
                  className="relative z-10 mt-3 w-full"
                >
                  <Link to="/projects/$id" params={{ id: p.id }}>
                    <Upload className="mr-1.5 h-4 w-4" />
                    {p.site_type === "fullstack" ? "管理 GitLab 发布" : p.current_deployment_id ? "上传新版本" : "上传静态产物"}
                  </Link>
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(o) => !o && setPendingDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除「{pendingDelete?.name}」？</AlertDialogTitle>
            <AlertDialogDescription>
              将永久删除该项目的所有部署版本、已上传的静态文件和预览地址，无法恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={remove.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (pendingDelete) remove.mutate(pendingDelete.id);
              }}
            >
              {remove.isPending ? "删除中…" : "确认删除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}
