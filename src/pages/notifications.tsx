import { useNavigate } from "react-router-dom";
import { RiArrowLeftLine } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-header";
import { NotificationsPanel } from "@/components/device-controls";

/** Notifications for this browser, opened from the account menu. */
export default function NotificationsPage() {
  const navigate = useNavigate();
  // Opened from the account menu, so Back goes to where you were; a link opened straight here goes to the posts.
  const back = () => (window.history.state?.idx > 0 ? navigate(-1) : navigate("/mail"));
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Notifications" description="For this browser only. Each phone or computer has its own switch." actions={<Button variant="outline" size="sm" onClick={back}><RiArrowLeftLine />Back</Button>} />
      <NotificationsPanel />
    </div>
  );
}
