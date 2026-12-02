import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/auth_/sso")({
  ssr: false,
  component: SsoComplete,
});

function SsoComplete() {
  const started = useRef(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      try {
        const response = await fetch("/api/public/sso/consume", {
          method: "POST",
        });
        if (!response.ok) throw new Error("登录已过期");
        const { tokenHash } = await response.json();
        const { data, error } = await supabase.auth.verifyOtp({
          token_hash: tokenHash,
          type: "email",
        });
        if (error || !data.session) throw new Error("无法建立登录会话");
        window.location.replace("/dashboard");
      } catch {
        setError(true);
      }
    })();
  }, []);
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="space-y-4 text-center">
        <h1 className="text-xl font-semibold">
          {error ? "登录未完成，请重新登录" : "正在完成统一登录…"}
        </h1>
        {error && (
          <>
            <Button asChild>
              <a href="/api/public/sso/start">重新登录</a>
            </Button>
            <p>
              <Link to="/auth" className="text-sm text-muted-foreground">
                返回登录页
              </Link>
            </p>
          </>
        )}
      </div>
    </div>
  );
}
