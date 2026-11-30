"use client";

import { useState } from "react";
import { Activity, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { loginFailure, loginUnreachable } from "@/lib/client-replies";
import { postLoginPath } from "@/lib/login-redirect";

/** One line per code the callback route can redirect back with — see
 *  src/app/api/auth/oidc/callback/route.ts. Codes only, never a raw error
 *  string, so nothing internal ever surfaces in the URL or on screen. */
const SSO_ERROR_COPY: Record<string, string> = {
  denied: "Sign-in was cancelled or could not be confirmed with Authelia.",
  exchange_failed: "Authelia rejected the sign-in exchange — try again.",
  verify_failed: "The sign-in response could not be verified — try again.",
  config: "SSO is not available right now.",
  settings: "The saved settings can't be read, so SSO sign-in is off until they are restored.",
  reauth: "Your provider didn't ask for your password, so this can't be confirmed. Try again, or set ADMIN_PASSWORD_HASH on the server.",
};

export function LoginForm({
  ssoConfigured,
  ssoError,
  reauth = false,
}: {
  ssoConfigured: boolean;
  ssoError: string | null;
  /** Arrived from Settings "Sign in again": the SSO button asks the provider for a real re-sign-in. */
  reauth?: boolean;
}) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    let res: Response;
    try {
      res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
    } catch (err) {
      setError(loginUnreachable(err));
      setBusy(false);
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(loginFailure(data));
      setBusy(false);
      return;
    }
    window.location.href = postLoginPath(window.location.hash);
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="w-full max-w-xs panel p-6 space-y-4">
        <div className="flex items-center gap-2 justify-center pb-2">
          <Activity size={18} className="text-accent" />
          <span className="font-mono text-lg font-semibold tracking-wide">
            night<span className="text-accent">watch</span>
          </span>
        </div>

        {ssoError && SSO_ERROR_COPY[ssoError] && <p role="alert" className="text-bad text-xs text-center">{SSO_ERROR_COPY[ssoError]}</p>}

        {ssoConfigured && (
          <>
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="w-full"
              onClick={() => {
                window.location.href = reauth ? "/api/auth/oidc/login?reauth=1" : "/api/auth/oidc/login";
              }}
            >
              <ShieldCheck size={15} />
              Sign in with SSO
            </Button>
            <div className="flex items-center gap-2">
              <div className="flex-1 h-px bg-line" />
              <span className="microlabel">or</span>
              <div className="flex-1 h-px bg-line" />
            </div>
          </>
        )}

        <form onSubmit={submit} className="space-y-4">
          <div>
            <Label htmlFor="password">Admin password</Label>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              autoFocus={!ssoConfigured}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
            />
          </div>
          {error && <p role="alert" className="text-bad text-xs">{error}</p>}
          <Button type="submit" disabled={busy || !password} className="w-full">
            {busy ? "Checking…" : "Unlock"}
          </Button>
        </form>
      </div>
    </div>
  );
}
