import { useNavigate } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NotificationsPanel } from "@/components/device-controls";

/** Notifications for this browser, opened from the account menu. */
export default function NotificationsPage() {
  const navigate = useNavigate();
  // Opened from the account menu, so Back goes to where you were; a link opened straight here goes to the posts.
  const back = () => (window.history.state?.idx > 0 ? navigate(-1) : navigate("/mail"));
  return (
    <div className="mx-auto w-full max-w-[680px] space-y-5">
      <div className="flex items-center gap-2">
        <Button variant="ghost" className="-ml-2 size-8 max-md:size-11" onClick={back} aria-label="Back"><ArrowLeft className="size-5" /></Button>
        <div className="min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">Notifications</h1>
          <p className="text-xs text-muted-foreground text-pretty">For this browser only. Each phone or computer has its own switch.</p>
        </div>
      </div>
      <NotificationsPanel />
    </div>
  );
}
