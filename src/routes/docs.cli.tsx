import { copyCliText } from "@/lib/cli-copy";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/theme-toggle";

import { Terminal, Copy, Download } from "lucide-react";
export const Route = createFileRoute("/docs/cli")({
  component: Manual,
  head: () => ({ meta: [{ title: "CLI 使用手册 · Protokit" }] }),
});
function Manual() {
  const { data, error } = useQuery({
    queryKey: ["cli-manual"],
    enabled: typeof window !== "undefined",
    queryFn: async () => {
      const [meta, manual] = await Promise.all([
        fetch("/cli/version.json"),
        fetch("/cli/manual.md"),
      ]);
      if (!meta.ok || !manual.ok) throw Error();
      const release: { version: string; filename: string; hash: string } =
        await meta.json();
      const text = (await manual.text()).replaceAll(
        "SITE_URL",
        location.origin,
      );
      return { ...release, text };
    },
  });
  const chapters = data?.text
    .split("\n## ")
    .slice(1)
    .map((s) => {
      const [title, ...body] = s.split("\n");
      return { title, body: body.join("\n") };
    });
  return (
    <div className="mx-auto max-w-6xl px-5 pb-24">
      <header className="flex items-center gap-4 border-b py-4 text-sm">
        <a href="/" className="mr-auto flex items-center gap-2 font-mono">
          <Terminal size={17} />
          protokit
        </a>
        <a href="/tokens">访问令牌</a>
        <ThemeToggle />
      </header>
      {!data ? (
        <p className="py-12">
          {error ? "手册加载失败，请刷新重试" : "正在加载 CLI 使用手册…"}
        </p>
      ) : (
        <div className="grid gap-10 pt-10 lg:grid-cols-[205px_minmax(0,1fr)]">
          <nav className="flex gap-3 overflow-auto whitespace-nowrap text-sm text-muted-foreground lg:sticky lg:top-8 lg:max-h-[90vh] lg:flex-col lg:self-start lg:border-r">
            {chapters?.map(({ title }, i) => (
              <a
                key={title}
                className="hover:text-foreground"
                href={"#section-" + i}
              >
                {title}
              </a>
            ))}
          </nav>
          <main className="min-w-0">
            <div className="font-mono text-xs text-muted-foreground">
              PROTOKIT / CLI v{data.version}
            </div>
            <h1 className="my-5 text-4xl font-semibold tracking-tight">
              CLI 使用手册
            </h1>
            <div className="flex flex-wrap gap-3">
              <Button asChild>
                <a href={"/cli/" + data.filename} download>
                  <Download />
                  下载离线安装包
                </a>
              </Button>
              <Button variant="outline" asChild>
                <a
                  download="Protokit-CLI.md"
                  href={
                    "data:text/markdown;charset=utf-8," +
                    encodeURIComponent(data.text)
                  }
                >
                  下载 Markdown
                </a>
              </Button>
              <Button variant="outline" asChild>
                <a href="/tokens">创建访问令牌</a>
              </Button>
            </div>
            <p className="mt-4 break-all font-mono text-xs text-muted-foreground">
              SHA-256 {data.hash}
            </p>
            {chapters?.map(({ title, body }, i) => (
              <section
                key={title}
                id={"section-" + i}
                className="mt-10 scroll-mt-6 space-y-4 border-t pt-7"
              >
                <h2 className="text-xl font-semibold">{title}</h2>
                {body.split(/```(?:sh|text|powershell)?/).map((block, j) =>
                  j % 2 && block.startsWith("prompt\n") ? (
                    <div
                      key={j}
                      className="rounded-xl border border-primary/20 bg-primary/5 p-4"
                    >
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-semibold">
                          AI Agent 提示词
                        </span>
                        <Button
                          size="sm"
                          onClick={() =>
                            copyCliText(block.replace(/^prompt\n/, "").trim())
                          }
                        >
                          <Copy />
                          复制提示词
                        </Button>
                      </div>
                      <p className="whitespace-pre-wrap break-words text-sm leading-7">
                        {block.replace(/^prompt\n/, "").trim()}
                      </p>
                    </div>
                  ) : j % 2 ? (
                    <div key={j} className="rounded-xl border bg-muted/60 p-4">
                      <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
                        {title === "命令参考" ? "REFERENCE" : "TERMINAL"}
                        <button
                          className="flex items-center gap-1"
                          onClick={() => copyCliText(block.trim())}
                        >
                          <Copy size={13} />
                          复制
                        </button>
                      </div>
                      <pre className="overflow-auto py-2 font-mono text-sm leading-7">
                        {block.trim()}
                      </pre>
                    </div>
                  ) : block.trim() ? (
                    <p
                      key={j}
                      className="whitespace-pre-line text-sm leading-7"
                    >
                      {block.trim()}
                    </p>
                  ) : null,
                )}
              </section>
            ))}
          </main>
        </div>
      )}
    </div>
  );
}
