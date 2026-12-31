import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { useInboxes, useInstance, useSession } from "@/lib/api";
import { useUiExtension } from "@/lib/extension";
import Login from "@/pages/login";

// The dashboard itself is loaded once someone is in, so signing in (and whatever an extension shows before it) is quick.
const AppShell = lazy(() => import("@/components/app-shell").then((m) => ({ default: m.AppShell })));
const Setup = lazy(() => import("@/pages/setup"));
const MailPage = lazy(() => import("@/pages/mail"));
const InboxWizard = lazy(() => import("@/pages/inbox-wizard"));
const InboxSettings = lazy(() => import("@/pages/inbox-settings"));
const Insights = lazy(() => import("@/pages/insights"));
const SettingsPage = lazy(() => import("@/pages/settings"));
const NotificationsPage = lazy(() => import("@/pages/notifications"));

function Splash() {
  return <div className="grid min-h-svh place-items-center"><Loader2 className="size-6 animate-spin text-muted-foreground" /></div>;
}

/** Addresses from when each category was an inbox of its own (`/inboxes/…`, `/mail/inbox/…`) go to the same place now. */
function Renamed() {
  const { pathname, search } = useLocation();
  return <Navigate to={pathname.replace(/^\/inboxes\//, "/categories/").replace(/^\/mail\/inbox\//, "/mail/category/") + search} replace />;
}

/** First run: go straight to creating a category. Nothing else is needed (Cloudflare and email copies are optional extras). */
function FirstRunGate({ children }: { children: React.ReactNode }) {
  const { data, isLoading, isFetching } = useInboxes();
  const { pathname } = useLocation();
  // An account that can only be looked at can't make one. Only asked when it matters: with no category there is nothing else to wait for.
  const none = data?.inboxes.length === 0;
  const instance = useInstance({ enabled: none });
  // An empty list that is still being refreshed may just be a cached copy from before the first category was made.
  if (isLoading || (isFetching && data?.inboxes.length === 0)) return <Splash />;
  if (none && instance.isPending) return <Splash />;
  if (none && pathname === "/mail" && !instance.data?.instance.read_only) return <Navigate to="/categories/new?first=1" replace />;
  return <>{children}</>;
}

export default function App() {
  const { data: session, isLoading, error } = useSession();
  const extension = useUiExtension();
  if (isLoading) return <Splash />;
  if (error || !session) return <div className="grid min-h-svh place-items-center p-6 text-sm text-destructive">Could not reach the API: {(error as Error)?.message}</div>;
  if (session.mode === "setup") return <Suspense fallback={<Splash />}><Setup /></Suspense>;
  if (!session.authenticated) {
    if (extension) return <extension.SignedOut session={session} />;
    if (session.mode === "access") return <div className="grid min-h-svh place-items-center p-6 text-center text-sm text-muted-foreground">Cloudflare Access did not authenticate this request.<br />Open this page through your Access login, then reload.</div>;
    return <Routes><Route path="/login" element={<Login />} /><Route path="*" element={<Navigate to="/login" replace />} /></Routes>;
  }
  // Every mail view is this same element, so that moving between them keeps the list on screen and rows can travel.
  const mail = <FirstRunGate><MailPage /></FirstRunGate>;
  return (
    <Suspense fallback={<Splash />}>
      <Routes>
        <Route path="/login" element={<Navigate to="/" replace />} />
        {/* Full-screen onboarding pages: no mail chrome. */}
        {/* Old links: Cloudflare setup now lives in Account settings. */}
        <Route path="/connect" element={<Navigate to="/settings?tab=cloudflare" replace />} />
        <Route path="/forwarding" element={<Navigate to="/settings?tab=cloudflare" replace />} />
        <Route path="/categories/new" element={<InboxWizard />} />
        <Route path="/inboxes/*" element={<Renamed />} />
        <Route element={<AppShell />}>
          <Route path="/" element={<Navigate to="/mail" replace />} />
          <Route path="/mail" element={mail} />
          <Route path="/mail/category/:inboxId" element={mail} />
          {["starred", "archived", "spam", "trash", "failed"].flatMap((view) => [`/mail/${view}`, `/mail/category/:inboxId/${view}`]).map((path) => <Route key={path} path={path} element={mail} />)}
          <Route path="/mail/inbox/*" element={<Renamed />} />
          <Route path="/categories/:id" element={<InboxSettings />} />
          <Route path="/insights/:inboxId?" element={<Insights />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/notifications" element={<NotificationsPage />} />
          {extension?.Pricing && <Route path="/pricing" element={<extension.Pricing />} />}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
