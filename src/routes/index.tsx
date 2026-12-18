import { createFileRoute } from "@tanstack/react-router";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import {
  BookOpen,
  Terminal,
  UploadCloud,
  Link2,
  ShieldCheck,
  GitBranch,
  Zap,
  Globe,
  ArrowRight,
} from "lucide-react";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Protokit · 用 AI 做的网站，一键发布" },
      {
        name: "description",
        content:
          "把用 AI 开发的网站发布上线，生成可分享的访问链接。支持静态页面和带后端功能的网站，让团队直接打开体验。",
      },
      { property: "og:title", content: "Protokit · 用 AI 做的网站，一键发布" },
      {
        property: "og:description",
        content:
          "用 AI 做好网站，交给 Protokit 发布。上传网站文件或关联代码仓库，即可分享给团队体验。",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Landing,
});

function Landing() {
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b bg-card/95 backdrop-blur">
        <nav
          aria-label="官网导航"
          className="mx-auto flex h-16 max-w-5xl items-center gap-2 px-4 sm:gap-8"
        >
          <a href="/" aria-label="Protokit 首页" className="flex items-center gap-2">
            <span className="grid size-7 place-items-center rounded-lg bg-primary text-primary-foreground">
              <Terminal className="size-4" strokeWidth={2.5} />
            </span>
            <span className="font-mono text-base font-semibold tracking-tight">protokit</span>
          </a>
          <div className="hidden items-center gap-6 text-sm font-medium text-muted-foreground sm:flex">
            <a href="#publish" className="transition-colors hover:text-primary">
              发布流程
            </a>
            <a href="#features" className="transition-colors hover:text-primary">
              产品功能
            </a>
          </div>
          <div className="ml-auto flex items-center gap-1 text-muted-foreground">
            <a
              href="/docs/cli"
              aria-label="CLI 使用手册"
              className="flex h-9 items-center gap-1.5 rounded-md px-1 text-sm transition-colors hover:bg-accent hover:text-foreground sm:gap-2 sm:px-2"
            >
              <BookOpen className="size-4" />
              <span>CLI<span className="hidden sm:inline"> 使用手册</span></span>
            </a>
            <ThemeToggle compact />
            <span className="mx-3 hidden h-5 w-px bg-border sm:block" />
            <Button asChild className="group gap-1.5 px-3 sm:px-4">
              <a href="/api/public/sso/start">
                登录
                <ArrowRight className="hidden motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5 min-[360px]:block" />
              </a>
            </Button>
          </div>
        </nav>
      </header>

      <main>
        <section className="mx-auto max-w-5xl px-4 py-24">
          <p className="text-sm font-semibold tracking-wide text-primary">让 AI 创作，轻松上线</p>
          <h1 className="mt-5 max-w-4xl text-[2.5rem] font-black leading-[1.15] tracking-tight sm:text-6xl lg:text-7xl">
            <span className="block">用 AI 做的网站，</span>
            <span className="mt-2 block text-primary">一键发布。</span>
          </h1>
          <p className="mt-7 max-w-xl text-base leading-8 text-muted-foreground sm:text-lg">
            把 AI 帮你做好的网站，变成人人都能打开的链接。无论是展示页面，还是带后端功能的应用，都能在这里发布，分享给团队直接体验。
          </p>
          <div className="mt-10 flex flex-wrap gap-3">
            <Button asChild size="lg">
              <a href="/api/public/sso/start">
                发布我的网站
                <ArrowRight className="ml-1 h-4 w-4" />
              </a>
            </Button>
          </div>

          <div id="publish" className="mt-14 scroll-mt-24 overflow-hidden rounded-lg border border-border bg-card">
            <div className="flex items-center gap-1.5 border-b border-border px-4 py-2.5">
              <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30" />
              <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30" />
              <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30" />
              <span className="ml-3 font-mono text-xs text-muted-foreground">从 AI 创作到网站上线</span>
            </div>
            <pre className="overflow-x-auto p-4 font-mono text-xs leading-6 text-muted-foreground">
{`01  用 AI 做好网站
02  上传网站文件，或关联代码仓库
03  点击发布，等待网站就绪
04  复制链接，分享给团队体验`}
            </pre>
          </div>
        </section>

        <section id="features" className="scroll-mt-16 border-t border-border">
          <div className="mx-auto max-w-5xl px-4 py-16">
            <h2 className="text-sm font-medium text-muted-foreground">简单的展示页，完整的应用，都能发布</h2>
            <div className="mt-6 grid gap-8 sm:grid-cols-2">
              <div className="rounded-lg border border-border p-6">
                <GitBranch className="h-5 w-5 text-primary" />
                <h3 className="mt-3 text-sm font-medium">带后端功能的网站</h3>
                <p className="mt-2 text-sm text-muted-foreground">
                  AI 开发的完整应用，也能在线体验。关联 GitLab 代码仓库后，平台自动完成构建和运行；后续代码更新，也会自动发布。
                </p>
              </div>
              <div className="rounded-lg border border-border p-6">
                <UploadCloud className="h-5 w-5 text-primary" />
                <h3 className="mt-3 text-sm font-medium">展示页面与交互原型</h3>
                <p className="mt-2 text-sm text-muted-foreground">
                  产品原型、活动页面、个人作品集，将可直接访问的网站文件打包为 ZIP，上传即可发布，方便他人打开浏览。
                </p>
              </div>
            </div>
          </div>
        </section>

        <section className="border-t border-border">
          <div className="mx-auto grid max-w-5xl gap-8 px-4 py-16 sm:grid-cols-3">
            <Feature
              icon={<Zap className="h-5 w-5 text-primary" />}
              title="随时更新，也能回退"
              desc="想法有变化，就发布新版本。保留历史记录，需要时可以恢复到之前的版本。"
            />
            <Feature
              icon={<Link2 className="h-5 w-5 text-primary" />}
              title="一个链接，轻松分享"
              desc="网站更新后，分享入口保持不变。把链接发给同事，直接打开就能体验。"
            />
            <Feature
              icon={<ShieldCheck className="h-5 w-5 text-primary" />}
              title="自己的项目，独立管理"
              desc="使用公司账号登录，在自己的工作台管理网站与发布记录。"
            />
          </div>
        </section>

        <section className="border-t border-border">
          <div className="mx-auto flex max-w-5xl flex-col items-start gap-4 px-4 py-16 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold tracking-tight">AI 已经帮你做好，现在让大家看到</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                <Globe className="mr-1 inline h-3.5 w-3.5" />
                登录后创建项目，上传文件或关联代码仓库，发布你的第一个网站。
              </p>
            </div>
            <Button asChild size="lg">
              <a href="/api/public/sso/start">发布我的网站</a>
            </Button>
          </div>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto max-w-5xl px-4 py-8 font-mono text-xs text-muted-foreground">
          protokit — static & full-stack deployment
        </div>
      </footer>
    </div>
  );
}

function Feature({
  icon,
  title,
  desc,
}: {
  icon: React.ReactNode;
  title: string;
  desc: string;
}) {
  return (
    <div>
      {icon}
      <h2 className="mt-3 text-sm font-medium">{title}</h2>
      <p className="mt-2 text-sm text-muted-foreground">{desc}</p>
    </div>
  );
}
