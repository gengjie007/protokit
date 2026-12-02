import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
  ArrowLeft,
  CheckCircle2,
  Copy,
  Info,
  Loader2,
  PlugZap,
  ShieldAlert,
  Wand2,
  XCircle,
} from "lucide-react";
import {
  gitlabAppSave,
  gitlabAppTest,
  gitlabSettingsGet,
  gitlabSettingsSave,
  gitlabSettingsValidate,
} from "@/lib/settings.functions";


import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";

export const Route = createFileRoute("/_authenticated/settings")({
  component: SettingsPage,
  head: () => ({
    meta: [
      { title: "GitLab 回调地址设置 | protokit" },
      {
        name: "description",
        content: "管理员在此配置 GitLab OAuth 回调地址，并校验其与授权时的 redirect_uri 是否一致。",
      },
      { property: "og:title", content: "GitLab 回调地址设置 | protokit" },
      {
        property: "og:description",
        content: "配置并校验 GitLab OAuth 回调地址，确保授权流程可用。",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

async function copyToClipboard(text: string) {
  if (!text) return;
  try {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        toast.success("复制成功");
        return;
      } catch {
        // HTTP/IP 入口或浏览器权限限制时，尝试兼容复制方式。
      }
    }
    const input = document.createElement("textarea");
    input.value = text;
    input.style.position = "fixed";
    input.style.left = "-9999px";
    document.body.appendChild(input);
    let copied = false;
    try {
      input.select();
      copied = document.execCommand("copy");
    } finally {
      input.remove();
    }
    if (!copied) throw new Error("复制失败");
    toast.success("复制成功");
  } catch {
    toast.error("复制失败，请手动复制");
  }
}

function SettingsPage() {
  const queryClient = useQueryClient();
  const getSettings = useServerFn(gitlabSettingsGet);
  const saveSettings = useServerFn(gitlabSettingsSave);
  const validateSettings = useServerFn(gitlabSettingsValidate);
  const saveApp = useServerFn(gitlabAppSave);
  const testApp = useServerFn(gitlabAppTest);

  const { data, isLoading } = useQuery({
    queryKey: ["gitlab-settings"],
    queryFn: () => getSettings({}),
  });

  const [url, setUrl] = useState<string>("");
  const [instanceUrl, setInstanceUrl] = useState<string>("");
  const [appId, setAppId] = useState<string>("");
  const [appSecret, setAppSecret] = useState<string>("");
  const [testResult, setTestResult] = useState<Awaited<ReturnType<typeof testApp>> | null>(null);

  useEffect(() => {
    if (!data) return;
    setUrl(data.callbackUrl ?? "");
    setInstanceUrl(data.instanceUrl ?? "");
    setAppId(data.appId ?? "");
    setAppSecret("");
    setTestResult(null);
  }, [data]);

  const isAdmin = data?.isAdmin ?? false;

  const saveAppMutation = useMutation({
    mutationFn: async () => {
      const url = instanceUrl.trim();
      const id = appId.trim();
      if (!url || !id) {
        throw new Error("请填写 GitLab 实例地址和应用 ID");
      }
      return saveApp({
        data: {
          instanceUrl: url,
          appId: id,
          ...(appSecret.trim() ? { appSecret: appSecret.trim() } : {}),
        },
      });
    },
    onSuccess: async () => {
      toast.success("GitLab 应用信息已保存");
      setAppSecret("");
      setTestResult(null);
      await queryClient.invalidateQueries({ queryKey: ["gitlab-settings"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "保存失败"),
  });

  const testAppMutation = useMutation({
    mutationFn: () =>
      testApp({
        data: {
          instanceUrl: instanceUrl.trim(),
          appId: appId.trim(),
          appSecret: appSecret.trim(),
        },
      }),
    onSuccess: (result) => setTestResult(result),
    onError: (e) => {
      setTestResult(null);
      toast.error(e instanceof Error ? e.message : "测试连接失败");
    },
  });




  const save = useMutation({
    mutationFn: async () =>
      saveSettings({
        data: {
          callbackUrl: url.trim(),
        },
      }),
    onSuccess: async () => {
      toast.success("配置已保存");
      await queryClient.invalidateQueries({ queryKey: ["gitlab-settings"] });
      validate.mutate();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "保存失败"),
  });

  const validate = useMutation({
    mutationFn: async () => validateSettings({}),
    onError: (e) => toast.error(e instanceof Error ? e.message : "校验失败"),
  });

  const result = validate.data;
  const displayUrl = url.trim();

  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <Link
        to="/dashboard"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        返回项目
      </Link>
      <h1 className="mt-4 text-xl font-semibold">设置</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        配置全局 GitLab 应用信息与 OAuth 回调地址，所有租户都会使用这里的配置连接 GitLab。
      </p>

      {isLoading ? (
        <div className="mt-8 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> 加载中…
        </div>
      ) : (
        <>
        <section className="mt-8 rounded-lg border border-border p-5">
          <div className="flex items-center justify-between">
            <h2 className="font-mono text-sm">GitLab 应用（全局）</h2>
            {isAdmin ? (
              <Badge variant="secondary">管理员</Badge>
            ) : (
              <Badge variant="outline" className="gap-1">
                <ShieldAlert className="h-3 w-3" /> 只读
              </Badge>
            )}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            填写后，所有用户连接 GitLab 时都使用这套应用凭据，用户只需绑定自己的仓库和分支。
          </p>

          <div className="mt-4 grid gap-4">
            <div className="space-y-2">
              <Label htmlFor="instanceUrl">GitLab 实例地址</Label>
              <Input
                id="instanceUrl"
                value={instanceUrl}
                disabled={!isAdmin}
                placeholder="https://gitlab.com"
                onChange={(e) => setInstanceUrl(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="appId">应用 ID（Application ID）</Label>
              <Input
                id="appId"
                value={appId}
                disabled={!isAdmin}
                placeholder="例如 3f9a1c..."
                onChange={(e) => setAppId(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="appSecret">应用密钥（Secret）</Label>
              <Input
                id="appSecret"
                type="password"
                autoComplete="new-password"
                value={appSecret}
                disabled={!isAdmin}
                placeholder={data?.hasAppSecret ? "已保存，留空表示不修改" : "请输入应用密钥"}
                onChange={(e) => setAppSecret(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                密钥加密后存储，保存后不再回显；留空表示保持原有密钥不变。
              </p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Button
              onClick={() => saveAppMutation.mutate()}
              disabled={
                !isAdmin ||
                saveAppMutation.isPending ||
                !instanceUrl.trim() ||
                !appId.trim()
              }
            >
              {saveAppMutation.isPending && (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              )}
              保存应用信息
            </Button>
            <Button
              variant="outline"
              onClick={() => testAppMutation.mutate()}
              disabled={!isAdmin || testAppMutation.isPending}
              title="测试当前输入的实例地址、应用 ID 和密钥"
            >
              {testAppMutation.isPending ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <PlugZap className="mr-1.5 h-3.5 w-3.5" />
              )}
              测试 GitLab 连接
            </Button>
          </div>

          {testResult && (
            <div className="mt-4 rounded-md border border-border p-4">
              <p className="font-mono text-xs">
                {testResult.ok ? "连接测试通过" : "连接测试未通过"}
              </p>
              <ul className="mt-3 space-y-2">
                {testResult.checks.map((c) => (
                  <li key={c.name} className="flex gap-2 text-xs">
                    {c.ok ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                    ) : (
                      <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
                    )}
                    <span>
                      <span className="font-mono">{c.name}</span>
                      <span className="text-muted-foreground"> — {c.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

        </section>

        <section className="mt-8 rounded-lg border border-border p-5">
          <div className="flex items-center justify-between">

            <h2 className="font-mono text-sm">回调地址（Redirect URI）</h2>
            {isAdmin ? (
              <Badge variant="secondary">管理员</Badge>
            ) : (
              <Badge variant="outline" className="gap-1">
                <ShieldAlert className="h-3 w-3" /> 只读
              </Badge>
            )}
          </div>

          {!isAdmin && (
            <p className="mt-3 text-xs text-muted-foreground">
              只有管理员可以修改此配置，你可以查看当前配置并执行校验。
            </p>
          )}

          <div className="mt-4 space-y-2">
            <Label htmlFor="callbackUrl">GitLab OAuth 回调地址</Label>
            <div className="flex gap-2">
              <Input
                id="callbackUrl"
                value={url}
                disabled={!isAdmin}
                placeholder="https://example.com/api/public/gitlab/callback"
                onChange={(e) => setUrl(e.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                className="shrink-0"
                disabled={!url}
                onClick={() => void copyToClipboard(url)}
                aria-label="复制回调地址"
              >
                <Copy className="h-4 w-4" />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              发起 OAuth 授权与换取令牌时都会使用此地址，请与 GitLab 应用设置中填写的地址保持一致。
            </p>
          </div>

          <div className="mt-6 flex flex-wrap gap-2">
            <Button onClick={() => save.mutate()} disabled={!isAdmin || save.isPending}>
              {save.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              保存配置
            </Button>
            <Button variant="outline" onClick={() => validate.mutate()} disabled={validate.isPending}>
              {validate.isPending ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wand2 className="mr-1.5 h-3.5 w-3.5" />
              )}
              校验一致性
            </Button>
          </div>

          <div className="mt-6 rounded-md border border-border bg-muted/30 p-4 text-sm">
            <div className="flex items-start gap-2">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="space-y-1">
                <p className="font-medium">如何把地址填到 GitLab？</p>
                <p className="text-xs text-muted-foreground">
                  GitLab 不支持通过 API 修改普通用户创建的 OAuth 应用回调地址，因此需要管理员手动把下方地址复制到 GitLab 应用设置里。
                </p>
                <ol className="list-decimal space-y-0.5 pl-4 text-xs text-muted-foreground">
                  <li>登录 GitLab，点击头像 → Preferences → Applications。</li>
                  <li>找到本网站对应的应用，点击 Edit。</li>
                  <li>把 Callback URL / Redirect URI 填成：
                    <code className="ml-1 rounded bg-background px-1 py-0.5 font-mono">
                      {result?.effectiveRedirectUri || displayUrl || "（请先配置或校验）"}
                    </code>
                    <button
                      type="button"
                      className="ml-1 inline-flex items-center text-primary hover:underline"
                      onClick={() => copyToClipboard(result?.effectiveRedirectUri || displayUrl)}
                    >
                      <Copy className="mr-0.5 h-3 w-3" /> 复制
                    </button>
                  </li>
                  <li>保存后重新在本站连接 GitLab 即可。</li>
                </ol>
              </div>
            </div>
          </div>

          {result && (
            <div className="mt-6 rounded-md border border-border bg-muted/30 p-4 text-sm">
              <div className="flex items-center gap-2">
                {result.ok ? (
                  <CheckCircle2 className="h-4 w-4 text-primary" />
                ) : (
                  <ShieldAlert className="h-4 w-4 text-destructive" />
                )}
                <span>{result.ok ? "配置一致，可正常授权" : "配置存在问题"}</span>
              </div>
              <dl className="mt-3 space-y-1 font-mono text-xs text-muted-foreground">
                <div>当前站点：{result.origin}</div>
                <div>配置地址：{result.configuredRedirectUri || "（未配置）"}</div>
                <div>OAuth 实际使用：{result.effectiveRedirectUri}</div>
              </dl>
              {result.issues.length > 0 && (
                <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-destructive">
                  {result.issues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              )}
              {result.nextSteps && result.nextSteps.length > 0 && (
                <div className="mt-3 border-t border-border pt-3">
                  <p className="text-xs font-medium">下一步操作：</p>
                  <ol className="mt-1 list-decimal space-y-1 pl-4 text-xs text-muted-foreground">
                    {result.nextSteps.map((step, idx) => (
                      <li key={idx}>{step}</li>
                    ))}
                  </ol>
                </div>
              )}
            </div>
          )}
        </section>
        </>
      )}

    </main>
  );
}
