import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { lovable } from "@/integrations/lovable/index";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { Terminal } from "lucide-react";

/** 只接受同源相对路径，避免开放重定向。 */
function safeNext(value: unknown): string | undefined {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//")
    ? value
    : undefined;
}

function authErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const message = error.message;
    if (typeof message === "string" && message) return message;
  }
  if (typeof error === "string" && error) return error;
  return "操作失败，请稍后重试";
}

export const Route = createFileRoute("/auth")({
  ssr: false,
  validateSearch: (s: Record<string, unknown>): { next?: string; sso_error?: string } => {
    const next = safeNext(s['next']);
    return { ...(next ? { next } : {}), ...(typeof s["sso_error"] === "string" ? { sso_error: s["sso_error"] } : {}) };
  },
  beforeLoad: async ({ search }) => {
    const { data } = await supabase.auth.getUser();
    if (data.user) throw redirect({ href: search.next ?? "/dashboard" });
  },
  head: () => ({
    meta: [
      { title: "登录 · Protokit 原型托管" },
      { name: "description", content: "登录 Protokit，上传静态原型包并立即获得可分享的预览地址。" },
      { property: "og:title", content: "登录 · Protokit 原型托管" },
      { property: "og:description", content: "登录后即可上传静态原型包并生成预览链接。" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const next = Route.useSearch().next ?? "/dashboard";
  const ssoError = Route.useSearch().sso_error;
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) window.location.replace(next);
    });
    return () => data.subscription.unsubscribe();
  }, [next]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || password.length < 6) {
      toast.error("请输入邮箱，密码至少 6 位");
      return;
    }
    setLoading(true);
    try {
      if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { emailRedirectTo: `${window.location.origin}${next}` },
        });
        if (error) throw error;
        if (!data.session) {
          toast.success("注册成功，请查收邮件完成验证后再登录");
          setMode("signin");
          return;
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (error) throw error;
      }
    } catch (error) {
      toast.error(authErrorMessage(error));
    } finally {
      setLoading(false);
    }
  };

  const google = async () => {
    setLoading(true);
    const result = await lovable.auth.signInWithOAuth("google", {
      redirect_uri: `${window.location.origin}${next}`,
    });
    if (result.error) {
      setLoading(false);
      toast.error("Google 登录失败，请重试");
      return;
    }
    if (result.redirected) return;
    window.location.replace(next);
  };

  return (
    <div className="min-h-screen">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4">
          <Link to="/" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Terminal className="h-4 w-4 text-primary" />
            <span className="font-mono">protokit</span>
          </Link>
          <ThemeToggle />
        </div>
      </header>
      <main className="mx-auto w-full max-w-sm px-4 py-12">
        <h1 className="text-2xl font-semibold tracking-tight">
          {mode === "signin" ? "登录你的工作台" : "创建账号"}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          上传静态原型包，立刻获得可分享的预览地址。
        </p>

        <div className="mt-8 space-y-3">
          <Button asChild className="w-full"><a href="/api/public/sso/start">使用公司 SSO 登录</a></Button>
          <p className="text-xs text-muted-foreground">在统一登录页选择奇虎用户，使用域账号和密码登录。</p>
          {ssoError && <p role="alert" className="text-sm text-destructive">
            {ssoError === "qihoo_only" ? "当前仅支持奇虎域账号，请选择奇虎用户。" :
              ssoError === "invalid_state" ? "登录请求无效或已过期，请重新发起 SSO 登录。" :
              "统一登录失败，请重新登录；若仍失败，请联系管理员检查 SSO 与本站认证服务。"}
          </p>}
        </div>

        <form onSubmit={submit} className="mt-8 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="email">邮箱</Label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">密码</Label>
            <Input
              id="password"
              type="password"
              autoComplete={mode === "signin" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="至少 6 位"
            />
          </div>
          <Button type="submit" className="w-full" disabled={loading}>
            {mode === "signin" ? "登录" : "注册"}
          </Button>
        </form>

        <div className="my-6 flex items-center gap-3 text-xs text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          或
          <span className="h-px flex-1 bg-border" />
        </div>

        <Button variant="outline" className="w-full" onClick={google} disabled={loading}>
          使用 Google 继续
        </Button>

        <button
          type="button"
          className="mt-6 w-full text-sm text-muted-foreground hover:text-foreground"
          onClick={() => setMode(mode === "signin" ? "signup" : "signin")}
        >
          {mode === "signin" ? "还没有账号？去注册" : "已有账号？去登录"}
        </button>
      </main>
    </div>
  );
}
