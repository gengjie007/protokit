import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
  ChevronDown,
  CircleHelp,
  GitBranch,
  Link2,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  gitlabAuthorizeUrl,
  gitlabBranches,
  gitlabLink,
  gitlabProjects,
  gitlabStatus,
  gitlabSync,
  
} from "@/lib/gitlab.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

type Props = {
  fullstack?: boolean;
  projectId: string;
  gitlabProjectId: number | null;
  gitlabPath: string | null;
  gitlabBranch: string | null;
  onChanged: () => void;
};

export function GitlabPanel({
  fullstack = false,
  projectId,
  gitlabProjectId,
  gitlabPath,
  gitlabBranch,
  onChanged,
}: Props) {
  const queryClient = useQueryClient();
  const status = useServerFn(gitlabStatus);
  const authorize = useServerFn(gitlabAuthorizeUrl);
  const listProjects = useServerFn(gitlabProjects);
  const listBranches = useServerFn(gitlabBranches);
  const link = useServerFn(gitlabLink);
  
  const sync = useServerFn(gitlabSync);

  const [search, setSearch] = useState("");
  const [selectedRepo, setSelectedRepo] = useState<string>(
    gitlabProjectId ? String(gitlabProjectId) : "",
  );
  const [branch, setBranch] = useState(gitlabBranch ?? "");
  const [expanded, setExpanded] = useState(false);

  const conn = useQuery({ queryKey: ["gitlab-status"], queryFn: () => status({}) });
  const connected = conn.isSuccess && (conn.data?.connected ?? false);

  const repos = useQuery({
    queryKey: ["gitlab-repos", search],
    queryFn: () => listProjects({ data: { search } }),
    enabled: expanded && connected,
    retry: false,
  });

  const branches = useQuery({
    queryKey: ["gitlab-branches", selectedRepo],
    queryFn: () => listBranches({ data: { gitlabProjectId: Number(selectedRepo) } }),
    enabled: expanded && connected && Boolean(selectedRepo),
    retry: false,
  });

  useEffect(() => {
    if (!branch && branches.data?.length) {
      setBranch(branches.data.includes("main") ? "main" : (branches.data[0] ?? ""));
    }
  }, [branches.data, branch]);

  const connectionError = repos.error ?? branches.error;

  useEffect(() => {
    if (connectionError instanceof Error && connectionError.message.includes("重新连接 GitLab")) {
      queryClient.invalidateQueries({ queryKey: ["gitlab-status"] });
    }
  }, [connectionError, queryClient]);

  const [authUrl, setAuthUrl] = useState<string | null>(null);

  const connectMutation = useMutation({
    mutationFn: async () => {
      // 点击事件中同步打开新标签页（避免异步被拦截），拿到授权地址后再写入。
      // 注意：不能用 noopener 特性，否则浏览器返回 null，无法后续写入地址。
      const tab = window.open("about:blank", "_blank");
      if (tab) tab.opener = null;
      try {
        const res = await authorize({});
        if (tab) tab.location.href = res.url;
        else setAuthUrl(res.url);
        return res;
      } catch (e) {
        tab?.close();
        throw e;
      }
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "无法发起授权"),
  });


  const linkMutation = useMutation({
    mutationFn: async () => {
      const repo = repos.data?.find((r) => String(r.id) === selectedRepo);
      if (!repo) throw new Error("请选择仓库");
      if (!branch) throw new Error("请选择分支");
      return link({
        data: {
          projectId,
          gitlabProjectId: repo.id,
          gitlabPath: repo.path,
          branch,
        },
      });
    },
    onSuccess: () => {
      toast.success("已绑定仓库并注册 Webhook，推送后将自动部署");
      onChanged();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "绑定失败"),
  });


  const syncMutation = useMutation({
    mutationFn: async () => sync({ data: { projectId } }),
    onSuccess: (res) => {
      toast.success(fullstack ? `发布请求已受理 · v${res.version}` : `已同步部署 v${res.version}（${res.fileCount} 个文件）`);
      onChanged();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "同步失败"),
  });

  return (
    <section className="mt-8 rounded-lg border border-border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <GitBranch className="h-4 w-4 text-primary" />
          <h2 className="text-sm font-medium">GitLab 自动部署</h2>
          {gitlabPath ? <Badge variant="secondary">{gitlabPath}</Badge> : null}
        </div>
        <div className="flex items-center gap-2">
          <Dialog>
            <DialogTrigger asChild>
              <Button
                size="sm"
                variant="ghost"
                className="text-muted-foreground"
              >
                <CircleHelp className="mr-1.5 h-4 w-4" />
                操作说明
              </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[85vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>GitLab 仓库绑定与部署</DialogTitle>
                <DialogDescription>
                  按以下步骤完成仓库绑定与代码部署。
                </DialogDescription>
              </DialogHeader>
              <ol className="list-decimal space-y-3 pl-5 text-sm leading-relaxed">
                <li>
                  先找该网站管理员给你添加权限，然后登录
                  <a
                    href="https://ai.code.geelib.qihoo.net/"
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary underline underline-offset-2"
                  >
                    极库云 GitLab
                  </a>
                  ，在 g-zyun-pm 群组下创建你的项目。
                </li>
                <li>
                  点击【绑定 GitLab】授权绑定，然后选择你的 Git
                  仓库（g-zyun-pm/你的项目名称），提交【保存 /
                  切换仓库】。若仓库已有代码，可点击【立即同步】部署并生成预览。
                </li>
                <li>
                  最后一步，想在自己的 Codex
                  一键自动部署代码，还需要下载安装管理员提供的【skill】并设置
                  GitLab 个人访问令牌，上传代码到 Git 项目。
                  <a
                    href="https://geelib.qihoo.net/geelib/knowledgeShare?shorturl=b4540b56285e991e7976e76120"
                    target="_blank"
                    rel="noreferrer"
                    className="ml-1 text-primary underline underline-offset-2"
                  >
                    查看说明
                  </a>
                </li>
              </ol>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline">知道了</Button>
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setExpanded((v) => !v)}
            aria-label={expanded ? "收起" : "展开"}
          >
            <ChevronDown
              className={cn(
                "h-4 w-4 text-muted-foreground transition-transform duration-200",
                expanded && "rotate-180",
              )}
            />
          </Button>
        </div>
      </div>

      {expanded ? (
        conn.isLoading ? (
          <p className="mt-4 text-sm text-muted-foreground">检查连接状态…</p>
        ) : !connected ? (
          <div className="mt-4">
            <p className="text-sm text-muted-foreground">
              连接你的 GitLab 账号后，可选择仓库分支，推送代码即自动部署新版本。
            </p>
            <Button
              className="mt-4"
              onClick={() => connectMutation.mutate()}
              disabled={connectMutation.isPending}
            >
              {connectMutation.isPending ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Link2 className="mr-1.5 h-4 w-4" />
              )}
              绑定 GitLab
            </Button>
            {authUrl ? (
              <p className="mt-3 text-xs text-muted-foreground">
                浏览器拦截了新窗口，请
                <a
                  href={authUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mx-1 text-primary underline"
                >
                  点此手动打开授权页
                </a>
                。
              </p>
            ) : null}
          </div>
        ) : connectionError ? (
          <div className="mt-4">
            <p role="alert" className="text-sm text-destructive">
              {connectionError instanceof Error ? connectionError.message : "GitLab 连接不可用"}
            </p>
            <Button
              className="mt-4"
              onClick={() => connectMutation.mutate()}
              disabled={connectMutation.isPending}
            >
              {connectMutation.isPending ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Link2 className="mr-1.5 h-4 w-4" />
              )}
              重新连接 GitLab
            </Button>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="grid gap-4 md:grid-cols-3">
              <div className="md:col-span-1">
                <Label className="text-xs">搜索仓库</Label>
                <Input
                  className="mt-1.5"
                  placeholder="按名称过滤"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <div>
                <Label className="text-xs">仓库</Label>
                <Select value={selectedRepo} onValueChange={setSelectedRepo}>
                  <SelectTrigger className="mt-1.5">
                    <SelectValue placeholder={repos.isLoading ? "加载中…" : "选择仓库"} />
                  </SelectTrigger>
                  <SelectContent>
                    {(repos.data ?? []).map((r) => (
                      <SelectItem key={r.id} value={String(r.id)}>
                        {r.path}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">分支</Label>
                <Select value={branch} onValueChange={setBranch}>
                  <SelectTrigger className="mt-1.5">
                    <SelectValue placeholder={branches.isLoading ? "加载中…" : "选择分支"} />
                  </SelectTrigger>
                  <SelectContent>
                    {(branches.data ?? []).map((b) => (
                      <SelectItem key={b} value={b}>
                        {b}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <p className="text-xs text-muted-foreground">
              {fullstack ? "绑定后自动发布指定分支。请使用平台配置的自建 GitLab。" : "从仓库根目录发布静态 HTML。"}
            </p>

            <div className="flex flex-wrap gap-2">
              <Button onClick={() => linkMutation.mutate()} disabled={linkMutation.isPending}>
                {linkMutation.isPending ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Link2 className="mr-1.5 h-4 w-4" />
                )}
                {gitlabProjectId ? "保存 / 切换仓库" : "绑定并开启自动部署"}
              </Button>
              {gitlabProjectId ? (
                <Button
                  variant="outline"
                  onClick={() => syncMutation.mutate()}
                  disabled={syncMutation.isPending}
                >
                  {syncMutation.isPending ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-1.5 h-4 w-4" />
                  )}
                  立即同步
                </Button>
              ) : null}
            </div>
          </div>
        )
      ) : null}
    </section>
  );
}
