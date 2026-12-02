import { createFileRoute, Outlet, redirect, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { currentUserIsAdmin } from "@/lib/settings.functions";
import { supabase } from "@/integrations/supabase/client";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Terminal, LogOut } from "lucide-react";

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
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4">
          <Link to="/dashboard" className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-primary" />
            <span className="font-mono text-sm">protokit</span>
          </Link>
          <div className="flex items-center gap-3">
            <ThemeToggle />
            {isAdmin === true && (
              <Link to="/settings" className="text-xs text-muted-foreground hover:text-foreground">
                设置
              </Link>
            )}
            <span className="hidden text-xs text-muted-foreground sm:inline">{user.email}</span>

            <Button variant="ghost" size="sm" onClick={signOut}>
              <LogOut className="mr-1.5 h-3.5 w-3.5" />
              退出
            </Button>
          </div>
        </div>
      </header>
      <Outlet />
    </div>
  );
}
