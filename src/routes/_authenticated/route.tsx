import {
  createFileRoute,
  Outlet,
  redirect,
  Link,
  useLocation,
} from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { currentUserIsAdmin } from "@/lib/settings.functions";
import { supabase } from "@/integrations/supabase/client";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import {
  BookOpen,
  ChevronDown,
  KeyRound,
  LogOut,
  Settings,
  Terminal,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) throw redirect({ to: "/auth" });
    return { user: data.user };
  },
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  const { user } = Route.useRouteContext();
  const account = user.email?.split("@")[0] || "用户";
  const projectsActive = useLocation({
    select: ({ pathname }) =>
      pathname === "/dashboard" || pathname.startsWith("/projects/"),
  });
  const queryClient = useQueryClient();
  const getIsAdmin = useServerFn(currentUserIsAdmin);
  const { data: isAdmin } = useQuery({
    queryKey: ["current-user-is-admin", user.id],
    queryFn: () => getIsAdmin(),
  });

  const signOut = async () => {
    await queryClient.cancelQueries();
    queryClient.clear();
    await supabase.auth.signOut();
    window.location.replace("/api/public/sso/start");
  };

  return (
    <div className="min-h-screen">
      <header className="border-b bg-card">
        <div className="mx-auto flex h-16 max-w-5xl items-center gap-2 px-4 sm:gap-8">
          <Link
            to="/dashboard"
            aria-label="Protokit 工作台"
            className="flex items-center gap-2"
          >
            <span className="grid size-7 place-items-center rounded-lg bg-primary text-primary-foreground">
              <Terminal className="size-4" strokeWidth={2.5} />
            </span>
            <span className="font-mono text-base font-semibold tracking-tight">
              protokit
            </span>
          </Link>
          <nav
            aria-label="工作台"
            className="hidden h-full gap-6 text-sm font-medium text-muted-foreground sm:flex"
          >
            <Link
              to="/dashboard"
              className="flex items-center border-b-2 border-transparent transition-colors hover:text-foreground data-[selected=true]:border-primary data-[selected=true]:text-primary"
              data-selected={projectsActive}
            >
              我的项目
            </Link>
            <Link
              to="/tokens"
              className="flex items-center border-b-2 border-transparent transition-colors hover:text-foreground data-[status=active]:border-primary data-[status=active]:text-primary"
            >
              访问令牌
            </Link>
          </nav>
          <div className="ml-auto flex items-center gap-1 text-muted-foreground">
            <a
              href="/docs/cli"
              aria-label="CLI 使用手册"
              title="CLI 使用手册"
              className="flex h-9 items-center gap-2 rounded-md px-2 text-sm transition-colors hover:bg-accent hover:text-foreground"
            >
              <BookOpen className="size-4" />
              <span className="hidden sm:inline">CLI 使用手册</span>
            </a>
            <ThemeToggle compact />
            <span className="mx-1 h-5 w-px bg-border sm:mx-3" />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  aria-label={`账号菜单，${account}`}
                  className="gap-2 px-1.5 data-[state=open]:bg-accent"
                >
                  <span className="grid size-7 place-items-center rounded-full bg-primary/10 font-mono text-sm font-semibold text-primary">
                    {account.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="hidden max-w-32 truncate text-foreground md:inline">
                    {account}
                  </span>
                  <ChevronDown className="transition-transform in-data-[state=open]:rotate-180" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" sideOffset={8} className="w-56">
                <DropdownMenuLabel className="break-all text-xs font-normal text-muted-foreground">
                  {user.email || account}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild className="sm:hidden">
                  <Link to="/tokens">
                    <KeyRound className="size-4" />
                    访问令牌
                  </Link>
                </DropdownMenuItem>
                {isAdmin === true && (
                  <DropdownMenuItem asChild>
                    <Link to="/settings">
                      <Settings className="size-4" />
                      设置
                    </Link>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={signOut}>
                  <LogOut className="size-4" />
                  退出登录
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>
      <Outlet />
    </div>
  );
}
