// What belongs to this device rather than the account: notifications in this browser, and where to install
// PostSink as an app. The account menu (components/account-menu.tsx) and the Notifications page use these.

import { useEffect, useState } from "react";
import { RiSmartphoneLine } from "@remixicon/react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldGroup } from "@/components/ui/field";
import { Panel, SwitchField } from "@/components/settings-panel";
import { useBox } from "@/lib/api";
import { INSTALL_STEPS, useInstallWay } from "@/lib/install";
import { currentSubscription, prefetchKey, pushSupport, savedChoices, sendTest, turnOff, turnOn, updateChoices, type PushChoices } from "@/lib/push";

// ---- notifications ---------------------------------------------------------------------------

const WHY_NOT: Record<"install" | "insecure" | "unsupported" | "denied", string> = {
  install: "On an iPhone or iPad, install PostSink first, then open it from the Home Screen and turn them on there.",
  insecure: "Notifications need the dashboard to be opened over https.",
  unsupported: "This browser can't show notifications from websites.",
  denied: "Notifications are blocked for this site. Allow them in your browser's site settings, then come back.",
};

/** Notifications in this browser: whether they are on, what they are about, and turning them on and off. */
export function useNotifications() {
  const support = pushSupport();
  const [on, setOn] = useState<boolean | null>(null);
  const [denied, setDenied] = useState(support === "ready" && Notification.permission === "denied");
  const [choices, setChoices] = useState<PushChoices>(savedChoices);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (support !== "ready") return;
    // Asked for before the switch is tapped: Safari wants `subscribe` to follow the tap with no network wait between.
    void prefetchKey().catch(() => {});
    void currentSubscription().then((s) => setOn(!!s && Notification.permission === "granted")).catch(() => setOn(false));
  }, [support]);

  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    try { await job(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const toggle = (want: boolean) => run(async () => {
    if (!want) { await turnOff(); setOn(false); return; }
    const ok = await turnOn();
    setOn(ok);
    if (!ok) setDenied(Notification.permission === "denied");
  });
  const choose = (next: PushChoices) => { setChoices(next); void run(() => updateChoices(next)); };
  const test = () => run(async () => { await sendTest(); toast.success("Sent. It should show in a moment."); });
  const why = support !== "ready" ? WHY_NOT[support] : denied ? WHY_NOT.denied : null;
  return { why, on, busy, choices, toggle, choose, test };
}

type Notifications = ReturnType<typeof useNotifications>;

/** "On", "Off", or nothing while it is still being read or where they can't be turned on: for the account menu. */
export function notificationState(n: Notifications): string {
  if (n.why) return "Off";
  return n.on === null ? "" : n.on ? "On" : "Off";
}

/** Everything about notifications in this browser, for the Notifications page. */
export function NotificationsPanel() {
  const n = useNotifications();
  const categories = useBox().data?.categories ?? [];
  const line = (key: "new_messages" | "relay_failures" | "previews", title: string, text: string) => <SwitchField title={title} text={text} checked={n.choices[key]} disabled={n.busy} onChange={(v) => n.choose({ ...n.choices, [key]: v })} />;
  return (
    <>
      <Panel><SwitchField title="Notifications on this device" text={n.why ?? "New posts show up here even when PostSink is closed."} checked={!!n.on} disabled={!!n.why || n.on === null || n.busy} onChange={(v) => void n.toggle(v)} /></Panel>
      {n.on && (
        <>
          <Card>
            <CardHeader><CardTitle>Tell me about</CardTitle></CardHeader>
            <CardContent><FieldGroup>
              {line("new_messages", "New posts", "When a post arrives.")}
              {line("relay_failures", "Relay failures", "When a relay has failed for good.")}
              {line("previews", "Show sender and subject", "Off: it only says there's a new post.")}
            </FieldGroup></CardContent>
          </Card>
          {categories.length > 0 && (
            <Card>
              <CardHeader><CardTitle>In these categories</CardTitle><CardDescription>A post is quiet when every category it is in is off.</CardDescription></CardHeader>
              <CardContent><FieldGroup>
                {categories.map((i) => <SwitchField key={i.id} title={i.name} checked={!n.choices.muted.includes(i.id)} disabled={n.busy} onChange={(v) => n.choose({ ...n.choices, muted: v ? n.choices.muted.filter((id) => id !== i.id) : [...n.choices.muted, i.id] })} />)}
              </FieldGroup></CardContent>
            </Card>
          )}
          <div><Button variant="outline" disabled={n.busy} onClick={() => void n.test()}>Send a test notification</Button></div>
        </>
      )}
      <InstallHint />
    </>
  );
}

/** Where this browser installs PostSink as an app. Nothing once it is the app, or where the browser can't. */
export function InstallHint() {
  const way = useInstallWay();
  const steps = INSTALL_STEPS[way];
  if (!steps) return null;
  return (
    <Alert><RiSmartphoneLine /><AlertTitle>Want PostSink as an app?</AlertTitle><AlertDescription>{steps}</AlertDescription></Alert>
  );
}
