import { copyCliText } from "@/lib/cli-copy";
import { ArrowLeft, BookOpen } from "lucide-react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  tokens,
  newToken,
  revoke,
  deleteRevokedToken,
} from "@/lib/cli.functions";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
export const Route = createFileRoute("/_authenticated/tokens")({
  component: Tokens,
});
const labels = {
  read: "读取",
  publish: "发布",
  manage: "管理",
  delete: "删除",
};
type Scope = keyof typeof labels;
function Tokens() {
  const { user } = Route.useRouteContext();
  const list = useServerFn(tokens),
    issue = useServerFn(newToken),
    revokeToken = useServerFn(revoke),
    remove = useServerFn(deleteRevokedToken);
  const [confirmation, setConfirmation] = useState<{
    id: string;
    name: string;
    action: "撤销" | "删除";
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const query = useQuery({
    queryKey: ["tokens", user.id],
    queryFn: () => list(),
  });
  async function confirmAction() {
    if (!confirmation || submitting) return;
    const { id, action } = confirmation;
    setSubmitting(true);
    try {
      await (action === "删除" ? remove : revokeToken)({ data: id });
      toast.success(`令牌已${action}`);
      await query.refetch();
    } catch {
      toast.error(`${action}失败，请刷新后重试`);
    } finally {
      setSubmitting(false);
      setConfirmation(null);
    }
  }

  const projects = useQuery({
    queryKey: ["token-projects", user.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("projects")
        .select("id,name,slug")
        .eq("user_id", user.id)
        .order("name");
      if (error) throw error;
      return data;
    },
  });
  const [days, setDays] = useState("30"),
    [all, setAll] = useState(true),
    [busy, setBusy] = useState(false),
    [secret, setSecret] = useState("");
  const config =
    'export PROTOKIT_SERVER="' +
    location.origin +
    '"\nexport PROTOKIT_TOKEN="' +
    secret +
    '"';
  return (
    <main className="mx-auto max-w-5xl px-4 pt-6 pb-12 sm:pt-8">
      <header className="mb-6 flex flex-col items-start">
        <Link
          to="/dashboard"
          className="group mb-5 inline-flex h-8 items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-primary"
        >
          <ArrowLeft className="size-4 motion-safe:transition-transform motion-safe:group-hover:-translate-x-0.5" />
          返回工作台
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
          访问令牌
        </h1>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm leading-6">
          <p className="text-muted-foreground">
            为每个 Agent 单独创建令牌，按需授权，随时可撤销。
          </p>
          <a
            className="inline-flex items-center gap-1.5 text-primary underline-offset-4 hover:underline"
            href="/docs/cli"
          >
            <BookOpen className="size-4" />
            查看使用手册
          </a>
        </div>
      </header>
      {secret ? (
        <div className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
          <h2>请立即保存，完整令牌仅显示一次</h2>
          <pre className="overflow-auto rounded bg-muted p-3 text-sm">
            {config}
          </pre>
          <div className="flex flex-wrap gap-2">
            {[secret, config].map((s, i) => (
              <Button key={i} variant="outline" onClick={() => copyCliText(s)}>
                {i ? "复制环境变量" : "复制令牌"}
              </Button>
            ))}
            <Button onClick={() => setSecret("")}>已保存，关闭</Button>
          </div>
        </div>
      ) : (
        <form
          className="space-y-5 rounded-xl border bg-card p-4 sm:p-6 text-sm accent-primary"
          onSubmit={async (e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const ids = data.getAll("project").map(String);
            if (!all && !ids.length)
              return void toast.error("请至少选择一个项目");
            setBusy(true);
            try {
              const expires_at = (
                days === "custom"
                  ? new Date(String(data.get("expiry")))
                  : new Date(Date.now() + Number(days) * 86400000)
              ).toISOString();
              const value = await issue({
                data: {
                  name: String(data.get("name")),
                  expires_at,
                  projects: all ? null : ids,
                  scopes: ["read", ...(data.getAll("scope") as Scope[])],
                },
              });
              setSecret(value);
              void query.refetch();
            } catch {
              toast.error("创建失败，请检查名称、有效期和项目范围");
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <label>
              令牌名称
              <Input
                name="name"
                className="mt-2"
                required
                maxLength={80}
                placeholder="例如 Codex"
              />
            </label>
            <label>
              有效期
              <select
                className="mt-2 block h-9 w-full rounded-md border bg-background px-3"
                value={days}
                onChange={(e) => setDays(e.target.value)}
              >
                {["7", "30", "90", "365", "custom"].map((d) => (
                  <option key={d} value={d}>
                    {d === "custom"
                      ? "自定义"
                      : d === "365"
                        ? "1 年"
                        : d + " 天"}
                  </option>
                ))}
              </select>
            </label>
            {days === "custom" && (
              <Input
                required
                name="expiry"
                type="datetime-local"
                aria-label="到期时间"
              />
            )}
          </div>
          <fieldset className="flex flex-wrap gap-x-6 gap-y-2">
            <legend className="mb-2 font-medium">项目范围</legend>
            {[true, false].map((x) => (
              <label className="inline-flex items-center gap-2" key={String(x)}>
                <input
                  type="radio"
                  checked={x === all}
                  onChange={() => setAll(x)}
                />{" "}
                {x ? "全部个人项目" : "指定项目"}
              </label>
            ))}
          </fieldset>
          {!all && (
            <div className="max-h-44 space-y-2 overflow-auto rounded border p-3">
              {projects.data?.map((p) => (
                <label key={p.id} className="block">
                  <input type="checkbox" name="project" value={p.id} /> {p.name}{" "}
                  · {p.slug}
                </label>
              ))}
              {!projects.data?.length &&
                (projects.error ? "项目读取失败" : "暂无可选项目")}
              <p>指定范围不可创建项目或管理账号授权。</p>
            </div>
          )}
          <fieldset className="flex flex-wrap gap-x-6 gap-y-2">
            <legend className="mb-2 font-medium">操作权限</legend>
            {Object.entries(labels).map(([k, title]) => (
              <label className="inline-flex items-center gap-2" key={k}>
                <input
                  type="checkbox"
                  name="scope"
                  value={k}
                  disabled={k === "read"}
                  defaultChecked={k === "read"}
                />{" "}
                {title}
              </label>
            ))}
          </fieldset>
          <div className="flex flex-col gap-4 border-t pt-5 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs leading-5 text-muted-foreground">
              发布可改变生产版本，绑定全栈仓库需要管理和发布权限。删除操作不可恢复。
            </p>
            <Button disabled={busy || !!query.error}>创建令牌</Button>
          </div>
        </form>
      )}
      <h2 className="mt-9 mb-3 text-lg font-semibold">我的令牌</h2>
      {query.error
        ? "读取令牌失败，请检查数据库迁移"
        : query.data?.length === 0
          ? "暂无访问令牌"
          : query.data?.map((t) => {
              const state = t.revoked_at
                ? "已撤销"
                : Date.parse(t.expires_at) <= Date.now()
                  ? "已过期"
                  : "有效";
              const date = (s: string | null) =>
                s ? new Date(s).toLocaleString() : "从未使用";
              return (
                <article
                  key={t.id}
                  className="space-y-2 border-t py-5 text-sm [overflow-wrap:anywhere]"
                >
                  <div className="flex items-center gap-3">
                    <strong>{t.name}</strong>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${state === "有效" ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}
                    >
                      {state}
                    </span>
                    {state !== "已过期" && (
                      <Button
                        className={
                          t.revoked_at
                            ? "ml-auto text-destructive hover:text-destructive"
                            : "ml-auto"
                        }
                        size="sm"
                        variant="outline"
                        disabled={submitting}
                        onClick={() =>
                          setConfirmation({
                            id: t.id,
                            name: t.name,
                            action: t.revoked_at ? "删除" : "撤销",
                          })
                        }
                      >
                        {t.revoked_at ? "删除" : "撤销"}
                      </Button>
                    )}
                  </div>
                  <p>
                    {t.scopes.map((k) => labels[k as Scope]).join("、")} ·{" "}
                    {t.projects
                      ?.map(
                        (id) =>
                          projects.data?.find((p) => p.id === id)?.slug ?? id,
                      )
                      .join("、") ?? "全部个人项目"}
                  </p>
                  <p className="flex flex-wrap gap-x-6 gap-y-1 text-xs leading-5 text-muted-foreground">
                    <span>创建 {date(t.created_at)}</span>
                    <span>最近使用 {date(t.last_used_at)}</span>
                    <span>到期 {date(t.expires_at)}</span>
                  </p>
                </article>
              );
            })}
      <AlertDialog
        open={!!confirmation}
        onOpenChange={(open) => {
          if (!open && !submitting) setConfirmation(null);
        }}
      >
        <AlertDialogContent className="max-w-[min(28rem,calc(100%-2rem))]">
          <AlertDialogHeader>
            <AlertDialogTitle className="[overflow-wrap:anywhere]">
              确认{confirmation?.action}令牌「{confirmation?.name}」？
            </AlertDialogTitle>
            <AlertDialogDescription className="leading-6">
              {confirmation?.action === "删除"
                ? "删除后，这枚已撤销的令牌将从个人列表中移除，无法恢复。历史审计记录仍会保留。"
                : "令牌将立即失效，使用它的 Agent 需要配置新令牌才能继续访问。已受理的部署会继续运行。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitting}>取消</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={submitting}
              onClick={confirmAction}
            >
              {submitting ? "处理中…" : `确认${confirmation?.action}`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}
