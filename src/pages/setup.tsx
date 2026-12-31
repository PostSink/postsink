import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { RiKeyLine } from "@remixicon/react";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ThemeToggle } from "@/components/theme-toggle";
import { ApiError, api, useSession } from "@/lib/api";

const MIN = 12;

export default function Setup() {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const ignored = useSession().data?.admin_password_ignored;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < MIN) return setError({ field: "password", message: `Use at least ${MIN} characters.` });
    if (password !== confirm) return setError({ field: "confirm", message: "The passwords don't match." });
    setBusy(true); setError(null);
    try {
      await api("/setup", { method: "POST", body: { password } });
      await qc.invalidateQueries({ queryKey: ["session"] });
    } catch (err) {
      setError({ field: err instanceof ApiError ? err.field : undefined, message: (err as Error).message });
    } finally { setBusy(false); }
  };
  const bad = (f: string) => error?.field === f;

  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="absolute top-4 right-4"><ThemeToggle /></div>
      <div className="w-full max-w-sm"><Card>
          <CardHeader>
            <CardTitle>Set up your dashboard</CardTitle>
            <CardDescription>Choose the password you'll use to sign in. Do it now: until a password is set, the first person to open this page chooses it.</CardDescription>
          </CardHeader>
          <CardContent><form onSubmit={submit}>
            <FieldGroup>
              <Field data-invalid={bad("password")}>
                <FieldLabel htmlFor="password">New password</FieldLabel>
                <Input id="password" type="password" autoFocus autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={bad("password")} />
                {bad("password") ? <FieldError>{error!.message}</FieldError> : <FieldDescription>At least {MIN} characters.</FieldDescription>}
              </Field>
              <Field data-invalid={bad("confirm")}>
                <FieldLabel htmlFor="confirm">Confirm password</FieldLabel>
                <Input id="confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-invalid={bad("confirm")} />
                {bad("confirm") ? <FieldError>{error!.message}</FieldError> : null}
              </Field>
              {error && !error.field ? <FieldError>{error.message}</FieldError> : null}
              {ignored ? <FieldError>Your ADMIN_PASSWORD secret is shorter than 12 characters or looks like a placeholder, so it isn't used.</FieldError> : null}
              <Field><Button type="submit" disabled={busy || !password || !confirm}>{busy ? <Spinner /> : <RiKeyLine />} Set password and continue</Button></Field>
            </FieldGroup>
          </form></CardContent>
      </Card></div>
    </div>
  );
}
