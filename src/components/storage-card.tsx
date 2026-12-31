import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { About, Panel, Row } from "@/components/settings-panel";
import { api, useApiMutation } from "@/lib/api";
import type { InstanceInfo } from "@shared/types";

/** Self-hosted: whether large posts are accepted and kept in R2. */
export function StorageCard({ storage }: { storage: InstanceInfo["storage"] }) {
  const save = useApiMutation((use_r2: boolean) => api("/settings", { method: "PUT", body: { use_r2 } }), [["instance"]]);
  return (
    <Panel>
      <Row>
        <About heading title="Large posts" className="flex-[1_1_18rem]">
          Up to 64 KB is kept in your database (512 KB signed). With R2, posts with a key take up to 1 MB.
          {!storage.r2_available && <> To switch this on, add an R2 bucket bound as <code className="font-mono text-xs">BUCKET</code> in <code className="font-mono text-xs">wrangler.jsonc</code> and redeploy (see “Large posts” in the README).</>}
        </About>
        {storage.r2_available && (
          <Switch aria-label="Use R2 for large posts" checked={storage.r2_enabled} disabled={save.isPending}
            onCheckedChange={async (v) => { try { await save.mutateAsync(v); toast.success(v ? "Large posts are on" : "Large posts are off"); } catch (e) { toast.error((e as Error).message); } }} />
        )}
      </Row>
    </Panel>
  );
}
