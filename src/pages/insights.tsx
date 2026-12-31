import { useState } from "react";
import { Navigate, useParams } from "react-router-dom";
import { AnalyticsPanel, RANGES, type Range } from "@/components/analytics-panel";
import { PageHeader } from "@/components/page-header";
import { Segmented } from "@/components/segmented";
import { useInboxes } from "@/lib/api";

export default function Insights() {
  const { inboxId } = useParams();
  const [range, setRange] = useState<Range>("7d");
  const { data, isFetching } = useInboxes();
  const inbox = data?.inboxes.find((i) => i.id === inboxId);
  if (inboxId && data && !inbox && !isFetching) return <Navigate to="/insights" replace />;
  return (
    <>
      <PageHeader
        title={`Insights · ${inbox?.name ?? "All categories"}`}
        description="How much came in, what was blocked, and how every relay did. Times are UTC."
        actions={<Segmented label="Time range" value={range} onChange={setRange} options={RANGES} />}
      />
      <AnalyticsPanel range={range} inboxId={inboxId} />
    </>
  );
}
