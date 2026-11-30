"use client";

/* THESIS: "Access" answers one question — who and what can reach this box —
   by putting the login gate beside the four doors that were previously
   invisible from the UI (MCP, kiosk, SSO, Dockge). It is one strip's detail on
   the Strips pattern, so the page owns the frame and these are subheads, not
   cards: Login password, Change password, System (MCP token + kiosk PIN), SSO,
   Orchestra, Outside check, then System access (what is actually in effect right now, config
   OR env, never which) and the API key scopes. Each form POSTs to
   /api/settings/system (or /api/settings/password), which persists into
   config.json's `system` block and wins over the matching env var on the next
   request (systemSetting() in src/lib/config.ts). Secrets stay write-only via
   SecretField. Each form reports its draft and last error upward
   (useFormReport) so the page head can name them. */

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ExternalLink, LogOut, RefreshCw, Save } from "lucide-react";
import { WriteAction } from "@/components/strips/write-action";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { ApiError, postJson } from "@/lib/client";
import { isStepUpRefusal } from "@/lib/api-error";
import { resetOrchestraStatus } from "@/lib/use-orchestra";
import { plainReason } from "@/lib/settings/page-model";
import { passwordFieldHints } from "@/lib/settings-field-checks";
import { useFormReport, useSavedFlash } from "@/components/settings/form-report";
import { CopyButton, ScopesPanel } from "@/components/settings/settings-reference";
import { ssoStepUpPending } from "@/lib/sso-step-up";
import { ClearAction, SecretField, type SettingsFullResponse } from "@/components/settings/settings-integrations";

type Data = SettingsFullResponse | undefined;
type Mutate = () => Promise<unknown>;

export const NO_PASSWORD_WARNING = "No admin password is set, so changes here need a sign-in from the last 10 minutes. Set ADMIN_PASSWORD_HASH to ask for a password instead.";

/** Beside a `stepUp: "reauth"` error: ends this session (as the side nav does) and goes to the login page. */
export function SignInAgain() {
  const [failed, setFailed] = useState(false);
  async function signOut() {
    setFailed(false);
    // The log archive is kept on purpose (no clearArchive): the person signs straight back in; the side-nav sign-out clears it because they are leaving.
    // Redirect only on success: after a failed call the session cookie is still valid. An expired session (401) is already signed out.
    const ok = await fetch("/api/auth/logout", { method: "POST" }).then((r) => r.ok || r.status === 401).catch(() => false);
    if (ok) window.location.href = "/login?reauth=1";
    else setFailed(true);
  }
  return <Button size="sm" variant="outline" onClick={signOut}>{failed ? "Sign-out failed, try again" : "Sign in again"}</Button>;
}

/** The current password a save of sign-in settings must carry; the hint is the same line the Generate button points at. */
export function StepUpField({ value, onChange, inputRef, hint, hintId }: { value: string; onChange: (v: string) => void; inputRef: React.RefObject<HTMLInputElement | null>; hint: string; hintId: string }) {
  return (
    <div>
      <Field label="Current password" required describedBy={hintId}>
        <Input ref={inputRef} type="password" autoComplete="current-password" value={value} onChange={(e) => onChange(e.target.value)} />
      </Field>
      <p id={hintId} className="mt-1 text-[0.7rem] text-ink-faint">{hint}</p>
    </div>
  );
}

/** A subhead inside the Access detail; the first one has no rule above it. */
function Sub({ title, badge, first, children }: { title: string; badge?: ReactNode; first?: boolean; children: ReactNode }) {
  return (
    <section className={first ? "space-y-3" : "space-y-3 pt-4 mt-4 border-t border-line/50"}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h3 className="microlabel">{title}</h3>
        {badge}
      </div>
      {children}
    </section>
  );
}

function AuthPanel({ data }: { data: Data }) {
  return (
    <div className="text-[0.7rem] text-ink-dim space-y-1.5">
      <p>
        Checked against a bcrypt hash — either set once via{" "}
        <span className="font-mono text-accent">npm run hash-password -- &apos;pass&apos;</span> and{" "}
        <span className="font-mono">ADMIN_PASSWORD_HASH</span> in the compose file, or rotated any time
        from the <span className="text-ink">Change password</span> form below. A password set there
        replaces the one from the compose file, which then stops signing in.
      </p>
      <p>The dashboard should also sit behind an NPM access list — two layers, always.</p>
      {data && !data.meta.authConfigured && <p className="text-bad">No password is set, so login is disabled outside dev.</p>}
    </div>
  );
}

function ChangePasswordCard({ data }: { data: Data }) {
  const configured = data?.meta.authConfigured ?? false;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, flashSaved] = useSavedFlash();

  const [nextTouched, setNextTouched] = useState(false);
  const [confirmTouched, setConfirmTouched] = useState(false);

  const { tooShort, tooLong, mismatch } = passwordFieldHints({ next, confirm, nextTouched, confirmTouched });
  const canSubmit = configured && current.length > 0 && next.length >= 8 && !tooLong && next === confirm && !saving;
  useFormReport("password", { dirty: current !== "" || next !== "" || confirm !== "", error });

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      await postJson("/api/settings/password", { currentPassword: current, newPassword: next }, { own401: true });
      setCurrent("");
      setNext("");
      setConfirm("");
      setNextTouched(false);
      setConfirmTouched(false);
      flashSaved();
    } catch (e) {
      setError(e instanceof Error && e.message ? plainReason(e.message) : "save failed");
    } finally {
      setSaving(false);
    }
  }

  if (!configured) {
    return (
      <p className="text-[0.7rem] text-ink-dim">
        No admin password is configured yet — set <span className="font-mono">ADMIN_PASSWORD_HASH</span> in
        the environment first (<span className="font-mono text-accent">npm run hash-password</span>), then
        it can be rotated from here.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-[0.7rem] text-ink-dim">
        Requires the current password. The new one is bcrypt-hashed and stored on the server —
        nothing here is ever echoed back.
      </p>
      <Field label="Current password" required>
        <Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
      </Field>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field
          label="New password"
          required
          hint={!tooShort && !tooLong ? "at least 8 characters" : undefined}
          errorClassName="text-bad"
          error={tooShort ? "New password needs at least 8 characters." : tooLong ? "Too long: the most is 72 bytes (72 plain letters, fewer with accents or emoji)." : undefined}
        >
          <Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} onBlur={() => setNextTouched(true)} placeholder="at least 8 characters" />
        </Field>
        <Field
          label="Confirm new password"
          required
          error={mismatch ? "Passwords don't match." : undefined}
          errorClassName="text-bad"
        >
          <Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} onBlur={() => setConfirmTouched(true)} />
        </Field>
      </div>
      <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
        {error && <span role="alert" className="text-[0.7rem] text-bad">{error}</span>}
        <span role="status" className="sr-only">{saved ? "Saved" : ""}</span><Badge variant="ok" aria-hidden className="nw-fade" data-on={saved ? "" : undefined}>saved</Badge>
        <Button size="sm" disabled={!canSubmit} onClick={handleSave}>
          <Save size={13} /> Save
        </Button>
      </div>
    </div>
  );
}

/** Ends every session on the server (the epoch), this browser included; the server answers with the cookie cleared. */
function SignOutEverywhereCard() {
  async function run() {
    await postJson("/api/auth/logout", { everywhere: true });
    // Same as the nav's Sign out: this machine's saved log output goes too; a storage failure never blocks it.
    await import("@/lib/log-archive").then((m) => m.clearArchive()).catch(() => {});
    window.location.href = "/login";
    await new Promise<never>(() => {}); // stay on "Signing out…" until the page unloads
  }
  return (
    <div className="flex items-center justify-between gap-3 flex-wrap">
      <p className="text-[0.7rem] text-ink-dim flex-1 min-w-[14rem]">
        Ends every session on the server: every browser, and the kiosk&apos;s admin unlock. Use it when a device is lost or a session was copied.
      </p>
      <WriteAction
        label="Sign out everywhere"
        icon={<LogOut size={12} />}
        say="Sign out every browser and the kiosk, including this one?"
        yes="Yes, sign out"
        danger
        flight="Signing out…"
        failure="Couldn’t sign out"
        softFailure={(e) => (e instanceof Error && e.message ? e.message : null)}
        run={run}
      />
    </div>
  );
}

/** MCP token (with server-generated regenerate) + kiosk PIN — both
 *  write-only via SecretField, saved together through
 *  POST /api/settings/system. Regenerating the MCP token also re-syncs
 *  hermes-settings.json's nightwatchMcpToken server-side (GOAL B's sync
 *  rule) — nothing to do here beyond calling the same route. */
function SystemConfigCard({ data, mutate }: { data: Data; mutate: Mutate }) {
  const mcpConfigured = data?.system.mcpTokenConfigured ?? false;
  const pinConfigured = data?.system.kioskPinConfigured ?? false;
  const pinSaved = data?.system.kioskPinSaved ?? false;
  const mcpEndpoint = data?.meta.mcpEndpoint;
  const updatedAt = data?.system.updatedAt;

  const [mcpDraft, setMcpDraft] = useState("");
  const [pinDraft, setPinDraft] = useState("");
  const [saveVersion, setSaveVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reauthMsg, setReauthMsg] = useState<string | null>(null);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [syncFailed, setSyncFailed] = useState(false);
  const authConfigured = data?.meta.authConfigured ?? false;
  const [password, setPassword] = useState("");
  const passwordRef = useRef<HTMLInputElement>(null);
  useFormReport("system", { dirty: Boolean(mcpDraft.trim() || pinDraft.trim()), error });

  /** A wrong password clears the field and puts the cursor back in it; a missing or rate-limited refusal keeps the text. */
  function stepUpFailed(e: ApiError) {
    setError(plainReason(e.message));
    if (e.stepUp === "reauth") setReauthMsg(plainReason(e.message));
    if (e.stepUp === "wrong") {
      setPassword("");
      passwordRef.current?.focus();
    }
  }

  /** Throws on failure so the WriteAction frame shows the reason (K10: nothing is sent before Yes). A step-up refusal goes to the footer instead: the cleared field disables Generate, which would drop a frame error. */
  async function generate() {
    setError(null);
    setSyncFailed(false);
    try {
      const res = (await postJson("/api/settings/system", { generateMcpToken: true, currentPassword: password })) as { generatedMcpToken?: string; hermesSyncFailed?: boolean };
      setSyncFailed(res.hermesSyncFailed === true);
      await mutate();
      setMcpDraft("");
      setSaveVersion((v) => v + 1);
      setRevealedToken(res.generatedMcpToken ?? null);
      setPassword("");
    } catch (e) {
      if (isStepUpRefusal(e)) return stepUpFailed(e);
      throw new Error(e instanceof Error && e.message ? plainReason(e.message) : "no reason given");
    }
  }

  /** Throws on failure so the WriteAction frame shows the reason; a step-up refusal goes to the footer like Generate's. Sends only the clear: text typed in either field stays for Save. */
  async function clearPin() {
    setError(null);
    try {
      await postJson("/api/settings/system", { clearKioskPin: true, currentPassword: password });
      await mutate();
      setPassword("");
    } catch (e) {
      if (isStepUpRefusal(e)) return stepUpFailed(e);
      throw new Error(e instanceof Error && e.message ? plainReason(e.message) : "no reason given");
    }
  }

  async function handleSave() {
    setSaving(true);
    setError(null);
    setSyncFailed(false);
    try {
      const body: Record<string, unknown> = {};
      if (mcpDraft.trim()) body.mcpToken = mcpDraft.trim();
      if (pinDraft.trim()) body.kioskPin = pinDraft.trim();
      body.currentPassword = password;
      const res = (await postJson("/api/settings/system", body)) as { hermesSyncFailed?: boolean } | undefined;
      setSyncFailed(res?.hermesSyncFailed === true);
      await mutate();
      setMcpDraft("");
      setPinDraft("");
      setRevealedToken(null);
      setPassword("");
      setSaveVersion((v) => v + 1);
    } catch (e) {
      if (isStepUpRefusal(e)) stepUpFailed(e);
      else setError(e instanceof Error && e.message ? plainReason(e.message) : "save failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-[0.7rem] text-ink-dim">
        A value saved here wins over its matching environment variable on the next request — no restart
        needed.
      </p>

      <div>
        <SecretField
          key={saveVersion}
          label="MCP token"
          action={
            <WriteAction
              label="Generate"
              icon={<RefreshCw size={12} />}
              primary
              confirm={mcpConfigured}
              say="Makes a new MCP token. Clients using the old one stop working until you give them the new one."
              yes="Yes, generate"
              flight="Generating…"
              failure="Couldn’t generate a token"
              disabled={authConfigured && !password}
              describedBy="system-step-up-hint"
              run={generate}
            />
          }
          configured={mcpConfigured}
          updatedAt={updatedAt}
          draft={mcpDraft}
          onDraftChange={setMcpDraft}
          placeholder="paste a token, or use Generate for a random 48-hex one"
        />
        {revealedToken && (
          <div className="mt-2 space-y-1">
            <p className="text-[0.7rem] text-ink-faint">
              Shown once — copy it now. It won&apos;t be shown again after you leave this page.
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 min-w-0 truncate rounded-md border border-line bg-bg px-2.5 py-2 font-mono text-[0.7rem] text-ink">
                {revealedToken}
              </code>
              <CopyButton value={revealedToken} label="MCP token" />
            </div>
          </div>
        )}
        {syncFailed && (
          <p role="status" className="mt-2 text-[0.7rem] text-warn/80">
            Hermes did not get the new token. Try again, or copy it into Hermes by hand.
          </p>
        )}
        {mcpConfigured && mcpEndpoint && (
          <p className="mt-1.5 font-mono text-[0.65rem] text-ink-faint break-all">
            claude mcp add nightwatch --transport http {mcpEndpoint} -H &quot;Authorization: Bearer
            $MCP_TOKEN&quot;
          </p>
        )}
      </div>

      <SecretField
        key={`pin-${saveVersion}`}
        label="Kiosk PIN"
        action={
          pinSaved && (
            <ClearAction
              ariaLabel="Clear kiosk PIN"
              say="Removes the saved kiosk PIN. The kiosk then uses KIOSK_PIN from the environment if one is set, and stays locked if not."
              failure="Couldn’t clear the PIN"
              disabled={authConfigured && !password}
              describedBy="system-step-up-hint"
              run={clearPin}
            />
          )
        }
        configured={pinConfigured}
        updatedAt={updatedAt}
        draft={pinDraft}
        onDraftChange={setPinDraft}
        placeholder="4-8 digits"
        describedBy="kiosk-pin-hint"
      />
      <p id="kiosk-pin-hint" className="text-[0.7rem] text-ink-faint -mt-2">
        {pinSaved
          ? "Replace it to change the PIN, or clear it. KIOSK_PIN in the environment applies only when none is saved."
          : pinConfigured
            ? "This PIN comes from KIOSK_PIN in the environment. A PIN saved here replaces it."
            : "No PIN set — kiosk elevation stays locked until you save one."}
      </p>

      {authConfigured && (
        <StepUpField value={password} onChange={setPassword} inputRef={passwordRef} hintId="system-step-up-hint" hint="Needed to generate a token or save anything in this card." />
      )}
      {data && !authConfigured && <p className="text-[0.7rem] text-warn/80">{NO_PASSWORD_WARNING}</p>}

      <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
        {error && <span role="alert" className="text-[0.7rem] text-bad">{error}</span>}
        {error && error === reauthMsg && <SignInAgain />}
        <Button size="sm" disabled={saving || (!mcpDraft.trim() && !pinDraft.trim()) || (authConfigured && !password)} onClick={handleSave}>
          <Save size={13} /> Save
        </Button>
      </div>

      <p className="text-[0.65rem] text-ink-faint">
        <span className="font-mono">NODE_EXTRA_CA_CERTS</span> and <span className="font-mono">SESSION_SECRET</span> stay
        environment-only — both are process-start values a live config write can&apos;t retroactively apply
        (the Node TLS trust store, and already-signed session tokens).
      </p>
    </div>
  );
}

function OrchestraSettingsCard({ data, mutate }: { data: Data; mutate: Mutate }) {
  const stored = data?.config.system?.orchestraUrl ?? "";
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [writeToken, setWriteToken] = useState("");
  const [seeded, setSeeded] = useState(false);
  const [saveVersion, setSaveVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, flashSaved] = useSavedFlash();
  const [error, setError] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);

  useEffect(() => {
    if (data && !seeded) {
      setUrl(stored);
      setSeeded(true);
    }
  }, [data, seeded, stored]);

  const changed = url.trim() !== stored || token.trim() !== "" || writeToken.trim() !== "";
  useFormReport("orchestra", { dirty: seeded && changed, error });

  async function handleSave() {
    setError(null);
    if (url.trim() && !/^https?:\/\/\S+$/.test(url.trim())) {
      setUrlError("Enter a full address, for example http://homelab.local:7420.");
      return;
    }
    setSaving(true);
    setUrlError(null);
    try {
      const body: Record<string, unknown> = { orchestraUrl: url };
      if (token.trim()) body.orchestraToken = token.trim();
      if (writeToken.trim()) body.orchestraWriteToken = writeToken.trim();
      await postJson("/api/settings/system", body);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 400 ? plainReason(e.message) : `Couldn't save${e instanceof Error && e.message ? `: ${plainReason(e.message)}` : "."}`);
      setSaving(false);
      return;
    }
    resetOrchestraStatus(); // a new service must not show the old one's last-known cards
    // The save has gone through, so a failed refresh is not a failed save; the URL field then keeps what was typed.
    const refreshed = await mutate().then(() => true, () => false);
    if (refreshed) setSeeded(false);
    setToken("");
    setWriteToken("");
    setSaveVersion((v) => v + 1);
    flashSaved();
    setSaving(false);
  }

  /** Throws on failure so the WriteAction frame shows the reason. */
  async function handleClear() {
    try {
      await postJson("/api/settings/system", { clearOrchestraToken: true });
      resetOrchestraStatus();
      await mutate();
      setSaveVersion((v) => v + 1);
    } catch (e) {
      throw new Error(e instanceof Error && e.message ? plainReason(e.message) : "no reason given");
    }
  }

  /** Same as handleClear, for the control token: the lane controls go away, the status view keeps working. */
  async function handleClearWrite() {
    try {
      await postJson("/api/settings/system", { clearOrchestraWriteToken: true });
      resetOrchestraStatus();
      await mutate();
      setSaveVersion((v) => v + 1);
    } catch (e) {
      throw new Error(e instanceof Error && e.message ? plainReason(e.message) : "no reason given");
    }
  }

  const tokenFromEnv = Boolean(data?.meta.orchestraTokenSet) && !data?.meta.orchestraTokenSaved;
  const writeFromEnv = Boolean(data?.meta.orchestraWriteTokenSet) && !data?.meta.orchestraWriteTokenSaved;

  return (
    <div className="space-y-3">
      <p className="text-[0.7rem] text-ink-dim">
        Connects the AI lanes page to the status service on the PC. Saved on this server; the token is never sent back to
        the browser.
      </p>
      <Field
        label="Service URL"
        hint="The PC's LAN address and port, exactly as the service binds them. The service refuses any other host name. Changing the address clears the saved tokens."
        error={urlError}
      >
        <Input placeholder="http://homelab.local:7420" value={url} onChange={(e) => { setUrl(e.target.value); setUrlError(null); }} />
      </Field>
      <SecretField
        key={saveVersion}
        label="Service token"
        configured={Boolean(data?.meta.orchestraTokenSet)}
        draft={token}
        onDraftChange={setToken}
        describedBy={tokenFromEnv ? "orchestra-token-hint" : undefined}
      />
      {tokenFromEnv && (
        <p id="orchestra-token-hint" className="text-[0.7rem] text-ink-faint -mt-2">
          Using the token from the server environment. Entering one here replaces it.
        </p>
      )}
      <SecretField
        key={`write-${saveVersion}`}
        label="Control token"
        configured={Boolean(data?.meta.orchestraWriteTokenSet)}
        draft={writeToken}
        onDraftChange={setWriteToken}
        describedBy="orchestra-write-hint"
      />
      <p id="orchestra-write-hint" className="text-[0.7rem] text-ink-faint -mt-2">
        {writeFromEnv
          ? "Using the control token from the server environment. Entering one here replaces it. "
          : ""}
        Lets a signed-in admin start, stop and restart lanes. Leave it empty to keep the lanes view read-only.
      </p>
      <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
        <div className="flex items-center gap-2 flex-wrap">
          {data?.meta.orchestraTokenSaved ? (
            <ClearAction
              say="Removes the saved Orchestra token. The AI lanes page can't reach it until you enter one again."
              failure="Couldn’t clear the token"
              run={handleClear}
            />
          ) : (
            <span />
          )}
          {data?.meta.orchestraWriteTokenSaved && (
            <ClearAction
              say="Removes the saved control token. The AI lanes page stays readable but can no longer start or stop lanes."
              failure="Couldn’t clear the control token"
              run={handleClearWrite}
            />
          )}
        </div>
        <div className="flex items-center gap-2">
          {error && <span role="alert" className="text-[0.7rem] text-bad">{error}</span>}
          <span role="status" className="sr-only">{saved ? "Saved" : ""}</span><Badge variant="ok" aria-hidden className="nw-fade" data-on={saved ? "" : undefined}>saved</Badge>
          <Button size="sm" disabled={saving || !changed} onClick={handleSave}>
            <Save size={13} /> Save
          </Button>
        </div>
      </div>
    </div>
  );
}

function OutsideCheckCard({ data, mutate }: { data: Data; mutate: Mutate }) {
  const stored = data?.config.system?.outsideCheckHost ?? "";
  const [host, setHost] = useState("");
  const [seeded, setSeeded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, flashSaved] = useSavedFlash();
  const [error, setError] = useState<string | null>(null);
  const [hostError, setHostError] = useState<string | null>(null);

  useEffect(() => {
    if (data && !seeded) {
      setHost(stored);
      setSeeded(true);
    }
  }, [data, seeded, stored]);

  const envOnly = !stored && Boolean(data?.meta.outsideCheckConfigured);
  const changed = host.trim() !== stored;
  useFormReport("outside", { dirty: seeded && changed, error });

  async function handleSave() {
    setError(null);
    setHostError(null);
    setSaving(true);
    try {
      await postJson("/api/settings/system", { outsideCheckHost: host });
      await mutate();
      setSeeded(false);
      flashSaved();
    } catch (e) {
      if (e instanceof ApiError && e.status === 400) setHostError(e.message); // the route's one fixed sentence
      else setError(`Couldn't save${e instanceof Error && e.message ? `: ${plainReason(e.message)}` : "."}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <Field
        label="Public address"
        hint={`The name people open from outside the house. The box checks it through public DNS and Cloudflare every 30 s. Leave it blank to turn the check off.${envOnly ? " Set by OUTSIDE_CHECK_HOST on the server." : ""}`}
        error={hostError}
      >
        <Input placeholder="status.example.com" value={host} onChange={(e) => { setHost(e.target.value); setHostError(null); }} />
      </Field>
      <div className="flex items-center justify-end gap-2 flex-wrap pt-1">
        {error && <span role="alert" className="text-[0.7rem] text-bad">{error}</span>}
        <span role="status" className="sr-only">{saved ? "Saved" : ""}</span><Badge variant="ok" aria-hidden className="nw-fade" data-on={saved ? "" : undefined}>saved</Badge>
        <Button size="sm" disabled={saving || !changed} onClick={handleSave}>
          <Save size={13} /> Save
        </Button>
      </div>
    </div>
  );
}

function SsoCard({ data, mutate }: { data: Data; mutate: Mutate }) {
  const secretConfigured = data?.system.oidcClientSecretConfigured ?? false;
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [seeded, setSeeded] = useState(false);
  const [saveVersion, setSaveVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reauthMsg, setReauthMsg] = useState<string | null>(null);
  const authConfigured = data?.meta.authConfigured ?? false;
  const [password, setPassword] = useState("");
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (data && !seeded) {
      setIssuer(data.config.system?.oidcIssuer ?? "");
      setClientId(data.config.system?.oidcClientId ?? "");
      setSeeded(true);
    }
  }, [data, seeded]);
  const sys = data?.config.system;
  const dirty = seeded && (issuer !== (sys?.oidcIssuer ?? "") || clientId !== (sys?.oidcClientId ?? "") || clientSecret !== "");
  // Only a pending change asks for the password; an untouched resend does not.
  const askPassword = authConfigured && seeded && ssoStepUpPending({ issuer, clientId, clientSecret }, sys ?? {});
  useFormReport("sso", { dirty, error });

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { oidcIssuer: issuer, oidcClientId: clientId };
      if (clientSecret.trim()) body.oidcClientSecret = clientSecret.trim();
      if (askPassword) body.currentPassword = password;
      await postJson("/api/settings/system", body);
      await mutate();
      setSeeded(false);
      setClientSecret("");
      setPassword("");
      setSaveVersion((v) => v + 1);
    } catch (e) {
      setError(e instanceof Error && e.message ? plainReason(e.message) : "save failed");
      if (isStepUpRefusal(e) && e.stepUp === "reauth") setReauthMsg(plainReason(e.message));
      if (isStepUpRefusal(e) && e.stepUp === "wrong") {
        setPassword("");
        passwordRef.current?.focus();
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-[0.7rem] text-ink-dim">
        Adds a &quot;Sign in with SSO&quot; option on the login page once all three are set. For a
        self-signed issuer, <span className="font-mono">NODE_EXTRA_CA_CERTS</span> must still be set in
        the environment — it&apos;s a process-start trust setting this page can&apos;t override.
      </p>
      <Field label="Issuer">
        <Input autoComplete="off" placeholder="http://homelab.local:9091" value={issuer} onChange={(e) => setIssuer(e.target.value)} />
      </Field>
      <Field label="Client ID">
        <Input autoComplete="off" placeholder="nightwatch" value={clientId} onChange={(e) => setClientId(e.target.value)} />
      </Field>
      <SecretField
        key={saveVersion}
        label="Client secret"
        configured={secretConfigured}
        draft={clientSecret}
        onDraftChange={setClientSecret}
      />
      {askPassword && (
        <StepUpField value={password} onChange={setPassword} inputRef={passwordRef} hintId="sso-step-up-hint" hint="Changing sign-in settings needs your current password." />
      )}
      {data && !authConfigured && <p className="text-[0.7rem] text-warn/80">{NO_PASSWORD_WARNING}</p>}
      <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
        {error && <span role="alert" className="text-[0.7rem] text-bad">{error}</span>}
        {error && error === reauthMsg && <SignInAgain />}
        <Button size="sm" disabled={saving || (askPassword && !password)} onClick={handleSave}>
          <Save size={13} /> Save
        </Button>
      </div>
    </div>
  );
}

function AccessRow({ name, badge, last, action, children }: { name: string; badge?: ReactNode; last?: boolean; action?: ReactNode; children: ReactNode }) {
  return (
    <div className={`flex items-start justify-between gap-2 ${last ? "" : "pb-3 border-b border-line/50"}`}>
      <div className="min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-medium text-ink">{name}</span>
          {badge}
        </div>
        <div className="mt-1 text-[0.7rem] text-ink-dim">{children}</div>
      </div>
      {action}
    </div>
  );
}

function SystemAccessPanel({ data }: { data: Data }) {
  const meta = data?.meta;
  const mcpOn = meta?.mcpEnabled ?? false;
  const mcpEndpoint = meta?.mcpEndpoint;
  const customPin = meta?.kioskPinConfigured ?? false;
  const dockgeUrl = meta?.dockgeUrl;
  const hermesOn = meta?.hermesApiConfigured ?? false;
  const ssoOn = meta?.ssoConfigured ?? false;
  const ssoIssuerHost = meta?.ssoIssuerHost;
  const open = "shrink-0 inline-flex min-h-11 min-w-11 items-center justify-center gap-1 text-xs text-accent hover:underline md:min-h-0 md:min-w-0";

  return (
    <div className="space-y-3">
      <p className="text-[0.7rem] text-ink-dim">
        What else can reach this box, quietly — checked here, in effect right now regardless of whether
        it came from the forms above or the environment.
      </p>

      <AccessRow
        name="MCP server"
        badge={mcpOn ? <Badge variant="ok">enabled</Badge> : <Badge variant="neutral">disabled</Badge>}
        action={mcpOn && mcpEndpoint ? <CopyButton value={mcpEndpoint} label="MCP endpoint" /> : undefined}
      >
        {mcpOn ? (
          <span className="font-mono break-all">{mcpEndpoint}</span>
        ) : (
          <>
            Set an MCP token in System above (or <span className="font-mono">MCP_TOKEN</span> in
            the environment) to enable <span className="font-mono">/api/mcp</span>.
          </>
        )}
      </AccessRow>

      <AccessRow
        name="Hermes API"
        badge={hermesOn ? <Badge variant="ok">configured</Badge> : <Badge variant="neutral">disabled</Badge>}
        action={
          <Link href="/hermes" className={open}>
            Open <ExternalLink size={12} />
          </Link>
        }
      >
        {hermesOn
          ? "Ops daemon control wired up."
          : "Set the Hermes API URL and token in the Hermes section's Daemon card (or HERMES_API_URL / HERMES_API_TOKEN in the environment) to enable the /hermes control page."}
      </AccessRow>

      <AccessRow name="SSO / Authelia" badge={ssoOn ? <Badge variant="ok">configured</Badge> : <Badge variant="neutral">not configured</Badge>}>
        {ssoOn ? (
          <>
            OIDC sign-in via <span className="font-mono">{ssoIssuerHost}</span>.
          </>
        ) : (
          <>Fill in the SSO form above to add a &quot;Sign in with SSO&quot; option on the login page.</>
        )}
      </AccessRow>

      <AccessRow
        name="Kiosk mode"
        badge={customPin ? <Badge variant="ok">custom PIN</Badge> : <Badge variant="neutral">no PIN</Badge>}
        action={
          <Link href="/kiosk" className={open}>
            Open <ExternalLink size={12} />
          </Link>
        }
      >
        {customPin ? "Custom PIN set in System above." : "No PIN configured — elevation is refused. Set one in System above."}
      </AccessRow>

      <AccessRow
        name="Stacks · Dockge"
        last
        action={
          dockgeUrl ? (
            <a href={dockgeUrl} target="_blank" rel="noreferrer" className={open}>
              Open <ExternalLink size={12} />
            </a>
          ) : undefined
        }
      >
        Manages the compose stacks this dashboard reads from — not this app&apos;s auth.
      </AccessRow>
    </div>
  );
}

/** The Access strip's detail: six subheads in a fixed order, then the API key scopes. */
export function AccessBody({ data, mutate }: { data: Data; mutate: Mutate }) {
  const configured = data?.meta.authConfigured ?? false;
  return (
    <div>
      <Sub
        first
        title="Login password"
        badge={configured ? <Badge variant="ok">password set</Badge> : <Badge variant="bad">no password</Badge>}
      >
        <AuthPanel data={data} />
      </Sub>
      <Sub title="Change password">
        <ChangePasswordCard data={data} />
      </Sub>
      <Sub title="Sign out everywhere">
        <SignOutEverywhereCard />
      </Sub>
      <Sub title="System">
        <SystemConfigCard data={data} mutate={mutate} />
      </Sub>
      <Sub title="SSO / OIDC" badge={data?.meta.ssoConfigured ? <Badge variant="ok">configured</Badge> : <Badge variant="neutral">not configured</Badge>}>
        <SsoCard data={data} mutate={mutate} />
      </Sub>
      <Sub title="Orchestra" badge={data?.meta.orchestraConfigured ? <Badge variant="ok">configured</Badge> : <Badge variant="neutral">not configured</Badge>}>
        <OrchestraSettingsCard data={data} mutate={mutate} />
      </Sub>
      <Sub title="Outside check" badge={data?.meta.outsideCheckConfigured || data?.config.system?.outsideCheckHost ? <Badge variant="ok">on</Badge> : <Badge variant="neutral">off</Badge>}>
        <OutsideCheckCard data={data} mutate={mutate} />
      </Sub>
      <Sub title="System access">
        <SystemAccessPanel data={data} />
      </Sub>
      <Sub title="API key scopes">
        <ScopesPanel />
      </Sub>
    </div>
  );
}
