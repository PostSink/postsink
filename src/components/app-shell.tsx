import { Suspense, useEffect } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { RiInformationLine } from "@remixicon/react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { AppSidebar } from "@/components/app-sidebar";
import { TopBar } from "@/components/top-bar";
import { TourProvider } from "@/components/tour";
import { refreshSubscription } from "@/lib/push";
import { useInstance } from "@/lib/api";

/** What the sidebar was last left as. */
const sidebarOpen = () => document.cookie.match(/(?:^|; )sidebar_state=(true|false)/)?.[1] !== "false";

/** shadcn's sidebar-07 block: the sidebar, and beside it a header over the page. */
export function AppShell() {
  const { pathname } = useLocation();
  const readOnly = useInstance().data?.instance.read_only;
  // Signed in: keep this browser's notifications registered to whoever that is (lib/push.ts).
  useEffect(() => { void refreshSubscription().catch(() => {}); }, []);
  // The mail view fills the window like a mail client; every other page is a normal scrolling page.
  const mail = pathname.startsWith("/mail");
  // A boundary for each part of the dashboard (the mail views are one), so that a part still downloading shows as
  // loading straight away instead of leaving the last page up.
  const page = (
    <Suspense key={pathname.split("/")[1]} fallback={<div className="grid flex-1 place-items-center"><Spinner /></div>}>
      <Outlet />
    </Suspense>
  );
  return (
    <SidebarProvider defaultOpen={sidebarOpen()}>
      <TourProvider>
        <AppSidebar />
        <SidebarInset>
          <div className={mail ? "flex h-svh min-w-0 flex-col" : "flex w-0 min-w-full flex-1 flex-col"}>
            <TopBar />
            {readOnly && <div className="p-4 pb-0"><Alert role="status"><RiInformationLine /><AlertTitle>Read only</AlertTitle><AlertDescription>{readOnly}</AlertDescription></Alert></div>}
            {mail ? <div className="min-h-0 flex-1">{page}</div> : <div className="flex flex-1 flex-col gap-4 p-4">{page}</div>}
          </div>
        </SidebarInset>
      </TourProvider>
    </SidebarProvider>
  );
}
