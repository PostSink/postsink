import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { RiLockLine } from "@remixicon/react";
import { BrandMark } from "@/components/brand-mark";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ThemeToggle } from "@/components/theme-toggle";
import { ApiError, api } from "@/lib/api";

function Shell({ description, children }: { description: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="absolute top-4 right-4"><ThemeToggle /></div>
      <div className="w-full max-w-sm">
        <Card>
          <CardHeader><CardTitle><div className="flex items-center gap-2"><div className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground"><BrandMark className="size-4" /></div>PostSink</div></CardTitle><CardDescription>{description}</CardDescription></CardHeader>
          <CardContent>{children}</CardContent>
        </Card>
      </div>
    </div>
  );
}

/** Signed in: forget what was known about the session and go in. */
function useEnter() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  return async () => {
    await qc.invalidateQueries({ queryKey: ["session"] });
    navigate("/", { replace: true });
  };
}

const MIN = 12;

/** The way back in, and the place to change the password: both take the Cloudflare account. */
function Forgot({ back }: { back: () => void }) {
  const [secret, setSecret] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const enter = useEnter();
  const bad = (f: string) => error?.field === f;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password && password.length < MIN) return setError({ field: "password", message: `Use at least ${MIN} characters.` });
    if (password !== confirm) return setError({ field: "confirm", message: "The passwords don't match." });
    setBusy(true); setError(null);
    try {
      await api("/recover", { method: "POST", body: { admin_password: secret, ...(password ? { password } : {}) } });
      await enter();
    } catch (err) { setError({ field: err instanceof ApiError ? err.field : undefined, message: (err as Error).message }); } finally { setBusy(false); }
  };

  return (
    <Shell description="Reset it from your Cloudflare account.">
      <form onSubmit={submit}>
          <FieldGroup>
          <ol className="list-decimal pl-4 text-muted-foreground">
            <li>Open your Worker, then <b>Settings → Variables and Secrets</b>.</li>
            <li>Add or replace a <b>Secret</b> named <code>ADMIN_PASSWORD</code>, at least {MIN} characters, and deploy.</li>
            <li>Enter it below. To change your password too, fill in a new one.</li>
          </ol>
            <Field data-invalid={bad("admin_password")}>
              <FieldLabel htmlFor="admin-password"><code>ADMIN_PASSWORD</code></FieldLabel>
              <Input id="admin-password" type="password" autoFocus autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} aria-invalid={bad("admin_password")} />
              {bad("admin_password") ? <FieldError>{error!.message}</FieldError> : null}
            </Field>
            <Field data-invalid={bad("password")}>
              <FieldLabel htmlFor="new-password">New password (optional)</FieldLabel>
              <Input id="new-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={bad("password")} />
              {bad("password") ? <FieldError>{error!.message}</FieldError> : <FieldDescription>At least {MIN} characters. Saving it signs out your other devices.</FieldDescription>}
            </Field>
            <Field data-invalid={bad("confirm")}>
              <FieldLabel htmlFor="confirm-password">Confirm new password</FieldLabel>
              <Input id="confirm-password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-invalid={bad("confirm")} />
              {bad("confirm") ? <FieldError>{error!.message}</FieldError> : null}
            </Field>
            {error && !error.field ? <FieldError>{error.message}</FieldError> : null}
            <Field>
              <Button type="submit" disabled={busy || !secret}>{busy ? <Spinner /> : <RiLockLine />} {password ? "Save and sign in" : "Sign in"}</Button>
              <Button type="button" variant="outline" onClick={back}>Back to sign in</Button>
            </Field>
          </FieldGroup>
      </form>
    </Shell>
  );
}

export default function Login() {
  const [forgot, setForgot] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const enter = useEnter();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await api("/login", { method: "POST", body: { password } });
      await enter();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  if (forgot) return <Forgot back={() => setForgot(false)} />;
  return (
    <Shell description="Enter your password.">
      <form onSubmit={submit}>
          <FieldGroup>
            <Field data-invalid={!!error}>
              <FieldLabel htmlFor="password">Password</FieldLabel>
              <Input id="password" type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={!!error} />
              {error ? <FieldError>{error}</FieldError> : null}
            </Field>
            <Field>
              <Button type="submit" disabled={busy || !password}>{busy ? <Spinner /> : <RiLockLine />} Sign in</Button>
              <Button type="button" variant="outline" onClick={() => setForgot(true)}>Forgot password?</Button>
            </Field>
          </FieldGroup>
      </form>
    </Shell>
  );
}

