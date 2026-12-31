// What belongs to this device rather than the account: the theme, notifications in this browser, and where to install
// PostSink as an app. The account menu (components/account-menu.tsx) and the Notifications page use these.

import { useEffect, useState } from "react";
import { Loader2, Monitor, Moon, Smartphone, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { CategoryDot } from "@/components/category";
import { useBox } from "@/lib/api";
import { INSTALL_STEPS, useInstallWay } from "@/lib/install";
import { currentSubscription, prefetchKey, pushSupport, savedChoices, sendTest, turnOff, turnOn, updateChoices, type PushChoices } from "@/lib/push";
import { cn } from "@/lib/utils";

// ---- theme -----------------------------------------------------------------------------------

const THEMES = [["light", "Light", Sun], ["dark", "Dark", Moon], ["system", "System", Monitor]] as const;

/** Light, dark or the system's choice, on this device: all three in view, one tap each. */
export function ThemeSwitch({ className }: { className?: string }) {
  const { theme, setTheme } = useTheme();
  return (
    <div role="radiogroup" aria-label="Theme" className={cn("grid h-8 grid-cols-3 gap-0.5 rounded-lg bg-muted p-0.5 max-md:h-11", className)}>
      {THEMES.map(([value, name, Icon]) => {
        const on = (theme ?? "system") === value;
        return (
          <button key={value} type="button" role="radio" aria-checked={on} onClick={() => setTheme(value)}
            className={cn("flex min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50", on && "bg-card text-foreground shadow-sm")}>
            <Icon className="size-4 shrink-0" />
            <span className="truncate">{name}</span>
          </button>
        );
      })}
    </div>
  );
}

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

const card = "overflow-hidden rounded-[10px] border bg-card divide-y";
const row = "flex min-h-12 items-center gap-3 px-4 py-2";

/** Everything about notifications in this browser, for the Notifications page. */
export function NotificationsPanel() {
  const n = useNotifications();
  const categories = useBox().data?.categories ?? [];
  const line = (key: "new_messages" | "relay_failures" | "previews", title: string, text: string) => (
    <label key={key} className={cn(row, "cursor-pointer")}>
      <span className="min-w-0 flex-1"><span className="block font-medium">{title}</span><span className="block text-xs text-muted-foreground">{text}</span></span>
      <Switch checked={n.choices[key]} disabled={n.busy} onCheckedChange={(v) => n.choose({ ...n.choices, [key]: v })} aria-label={title} />
    </label>
  );
  return (
    <div className="space-y-5">
      <div className={card}>
        <div className={cn(row, "min-h-14")}>
          <span className="min-w-0 flex-1">
            <span className="block font-medium">Notifications on this device</span>
            <span className="block text-xs text-muted-foreground">{n.why ?? "New posts show up here even when PostSink is closed."}</span>
          </span>
          {!n.why && (n.on === null
            ? <Loader2 className="mx-1.5 size-4 shrink-0 animate-spin text-muted-foreground" />
            : <Switch checked={n.on} disabled={n.busy} onCheckedChange={(v) => void n.toggle(v)} aria-label="Notifications on this device" />)}
        </div>
      </div>
      {n.on && (
        <>
          <section>
            <h2 className="mb-2 px-1 text-xs font-semibold text-muted-foreground">Tell me about</h2>
            <div className={card}>
              {line("new_messages", "New posts", "When a post arrives.")}
              {line("relay_failures", "Relay failures", "When a relay has failed for good.")}
              {line("previews", "Show sender and subject", "Off: it only says there's a new post.")}
            </div>
          </section>
          {categories.length > 0 && (
            <section>
              <h2 className="mb-2 px-1 text-xs font-semibold text-muted-foreground">In these categories</h2>
              <p className="mb-2 px-1 text-xs text-muted-foreground">A post is quiet when every category it is in is off.</p>
              <div className={card}>
                {categories.map((i) => {
                  const heard = !n.choices.muted.includes(i.id);
                  return (
                    <label key={i.id} className={cn(row, "cursor-pointer")}>
                      <CategoryDot color={i.color} />
                      <span className="min-w-0 flex-1 truncate font-medium">{i.name}</span>
                      <Switch checked={heard} disabled={n.busy} aria-label={`Notifications from ${i.name}`}
                        onCheckedChange={(v) => n.choose({ ...n.choices, muted: v ? n.choices.muted.filter((id) => id !== i.id) : [...n.choices.muted, i.id] })} />
                    </label>
                  );
                })}
              </div>
            </section>
          )}
          <Button variant="outline" className="w-full max-md:h-10 md:w-auto" disabled={n.busy} onClick={() => void n.test()}>Send a test notification</Button>
        </>
      )}
      <InstallHint />
    </div>
  );
}

/** Where this browser installs PostSink as an app. Nothing once it is the app, or where the browser can't. */
export function InstallHint() {
  const way = useInstallWay();
  const steps = INSTALL_STEPS[way];
  if (!steps) return null;
  return (
    <div className="flex gap-3 rounded-[14px] border border-dashed bg-muted/60 px-4 py-3.5 text-sm">
      <Smartphone className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
      <div>
        <p className="font-semibold">Want PostSink as an app?</p>
        <p className="text-muted-foreground">{steps}</p>
      </div>
    </div>
  );
}
