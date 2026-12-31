import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { About, CheckField, Choices, Labelled, Panel, Row } from "@/components/settings-panel";
import { useBox, useInboxes } from "@/lib/api";
import { useUiExtension } from "@/lib/extension";
import { exportMessages, inboxSummary, type ExportFormat } from "@/lib/export";
import type { Category } from "@shared/sources";

/**
 * Download posts as CSV (opens in a spreadsheet, one column per field) or JSON. For one category, or for everything.
 * The file never contains keys, tokens, secrets or the addresses people post to, so it's safe to pass around.
 */
function useExport() {
  const inbox = useInboxes().data?.inboxes.find((i) => i.one);
  const categories = useBox().data?.categories ?? [];
  const [format, setFormat] = useState<ExportFormat>("csv");
  const [spam, setSpam] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [downloaded, setDownloaded] = useState<string | null>(null);

  const run = async (category?: Category, as: ExportFormat = format) => {
    setProgress({ done: 0, total: 0 });
    setDownloaded(null);
    try {
      const r = await exportMessages({
        category: category?.id, folder: spam ? "all" : "inbox", format: as,
        onProgress: (done, total) => setProgress({ done, total }),
        name: category?.name,
        extra: { category: category?.name, categories: categories.map((c) => c.name), inbox: inbox && inboxSummary(inbox) },
      });
      setDownloaded(r.filename);
      toast.success(`Downloaded ${r.count.toLocaleString()} ${r.count === 1 ? "post" : "posts"}`, { description: r.filename });
    } catch (e) { toast.error((e as Error).message); }
    finally { setProgress(null); }
  };

  const counted = progress && progress.total > 0 ? `${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} posts…` : null;
  return { categories, format, setFormat, spam, setSpam, busy: progress !== null, counted, downloaded, forget: () => setDownloaded(null), run };
}

/** In Inbox settings: everything, as a row of a panel. */
export function ExportRow({ refused }: { refused?: string }) {
  const x = useExport();
  const off = !!refused || x.busy;
  return (
    <>
      <Row>
        <About title="Export">{refused ?? x.counted ?? "Every post in this inbox. No keys or secrets in the file."}</About>
        <div className="flex flex-wrap gap-2">
          {(["csv", "json"] as const).map((format) => <Button key={format} type="button" variant="outline" disabled={off} onClick={() => x.run(undefined, format)}>Export {format.toUpperCase()}</Button>)}
        </div>
      </Row>
      {!refused && <CheckField title="Include spam in the export" checked={x.spam} onChange={x.setSpam} disabled={off} />}
    </>
  );
}

const FORMATS = [["csv", "CSV", "Opens in a spreadsheet, one column per field."], ["json", "JSON", "For scripts. One object per post."]] as const;

/** In Account settings: any category, or everything. `refused` says why the account may not. */
export function ExportPanel({ refused }: { refused?: string }) {
  const x = useExport();
  const hasPlan = !!useUiExtension()?.Plan;
  const [which, setWhich] = useState("all");
  const chosen = x.categories.find((c) => c.id === which);
  const off = !!refused || x.busy;
  return (
    <>
      {refused && (
        <Panel>
          <Row>
            <About title={refused.replace(/\.$/, "")}>Your posts stay here either way.</About>
            {hasPlan && <Button asChild><Link to="/settings?tab=plan" replace>See plan and billing</Link></Button>}
          </Row>
        </Panel>
      )}
      <Panel>
        <Field>
          <FieldLabel htmlFor="export-which">Which posts</FieldLabel>
          <Select value={which} onValueChange={(v) => { setWhich(v); x.forget(); }} disabled={off}>
            <SelectTrigger id="export-which"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Everything</SelectItem>
              {x.categories.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </Field>
        <Labelled group label="Format"><Choices label="Format" value={x.format} onChange={(id) => { x.setFormat(id); x.forget(); }} options={FORMATS.map(([value, title, text]) => ({ value, title, text, disabled: off }))} /></Labelled>
        <CheckField title="Include posts blocked as spam" checked={x.spam} onChange={x.setSpam} disabled={off} />
        <Field>
          <Button disabled={off} onClick={() => x.run(chosen)}>{x.busy && <Spinner />}{x.busy ? "Preparing…" : `Download ${x.format.toUpperCase()}`}</Button>
          <FieldDescription role="status">{x.counted ?? (x.downloaded ? `Downloaded ${x.downloaded}` : "The file has your posts and their fields. It never has keys, tokens, secrets or the addresses people post to, so it's safe to pass on.")}</FieldDescription>
        </Field>
      </Panel>
    </>
  );
}
