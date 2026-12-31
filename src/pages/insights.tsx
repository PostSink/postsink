import { useState } from "react";
import { Navigate, useParams } from "react-router-dom";
import { AnalyticsPanel, RANGES, type Range } from "@/components/analytics-panel";
import { PageHeader } from "@/components/page-header";
import { Segmented } from "@/components/segmented";
import { useBox } from "@/lib/api";

export default function Insights() {
  const { categoryId } = useParams();
  const [range, setRange] = useState<Range>("7d");
  const { data, isFetching } = useBox();
  const category = data?.categories.find((c) => c.id === categoryId);
  if (categoryId && data && !category && !isFetching) return <Navigate to="/insights" replace />;
  return (
    <>
      <PageHeader
        title={category ? `Insights: ${category.name}` : "Insights"}
        description="How much came in, what was blocked, and how every relay did. Times are UTC."
        actions={<Segmented label="Time range" value={range} onChange={setRange} options={RANGES} />}
      />
      <AnalyticsPanel range={range} categoryId={categoryId} />
    </>
  );
}
