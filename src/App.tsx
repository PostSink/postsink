import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { useSession } from "@/lib/api";
import { movedPath, SETTINGS_PATH } from "@/lib/scope";
import { useUiExtension } from "@/lib/extension";
import Login from "@/pages/login";

// The dashboard itself is loaded once someone is in, so signing in (and whatever an extension shows before it) is quick.
const AppShell = lazy(() => import("@/components/app-shell").then((m) => ({ default: m.AppShell })));
const Setup = lazy(() => import("@/pages/setup"));
const MailPage = lazy(() => import("@/pages/mail"));
const InboxSettings = lazy(() => import("@/pages/inbox-settings"));
const Insights = lazy(() => import("@/pages/insights"));
const SettingsPage = lazy(() => import("@/pages/settings"));
const NotificationsPage = lazy(() => import("@/pages/notifications"));

function Splash() {
  return <div className="grid min-h-svh place-items-center"><Loader2 className="size-6 animate-spin text-muted-foreground" /></div>;
}

/** Addresses from when each category was an inbox of its own go to where that is now. */
function Moved() {
  const { pathname, search } = useLocation();
  return <Navigate to={movedPath(pathname, search) ?? "/mail"} replace />;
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
  const mail = <MailPage />;
  return (
    <Suspense fallback={<Splash />}>
      <Routes>
        <Route path="/login" element={<Navigate to="/" replace />} />
        {/* Full-screen onboarding pages: no mail chrome. */}
        {/* Old links: Cloudflare setup now lives in Account settings. */}
        <Route path="/connect" element={<Navigate to="/settings?tab=cloudflare" replace />} />
        <Route path="/forwarding" element={<Navigate to="/settings?tab=cloudflare" replace />} />
        <Route path="/categories/*" element={<Moved />} />
        <Route path="/inboxes/*" element={<Moved />} />
        <Route element={<AppShell />}>
          <Route path="/" element={<Navigate to="/mail" replace />} />
          <Route path="/mail" element={mail} />
          <Route path="/mail/category/:categoryId" element={mail} />
          {["starred", "archived", "spam", "trash", "failed"].flatMap((view) => [`/mail/${view}`, `/mail/category/:categoryId/${view}`]).map((path) => <Route key={path} path={path} element={mail} />)}
          <Route path="/mail/inbox/*" element={<Moved />} />
          <Route path={SETTINGS_PATH} element={<InboxSettings />} />
          <Route path="/insights/:categoryId?" element={<Insights />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/notifications" element={<NotificationsPage />} />
          {extension?.Pricing && <Route path="/pricing" element={<extension.Pricing />} />}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
