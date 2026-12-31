import { useState } from "react";
import { Link } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { About, choiceTile, Panel, Row, settingsButton, settingsField } from "@/components/settings-panel";
import { useBox, useInboxes } from "@/lib/api";
import { useUiExtension } from "@/lib/extension";
import { exportMessages, inboxSummary, type ExportFormat } from "@/lib/export";
import { cn } from "@/lib/utils";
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
    <Row>
      <About title="Export" className="flex-[1_1_18rem]">
        {refused ?? x.counted ?? "Every post in this inbox. No keys or secrets in the file."}
        {!refused && <label className="mt-1.5 flex items-center gap-2"><Checkbox checked={x.spam} onCheckedChange={(v) => x.setSpam(v === true)} disabled={off} /> Include spam</label>}
      </About>
      <div className="flex gap-2 max-sm:grid max-sm:w-full max-sm:grid-cols-2">
        {(["csv", "json"] as const).map((format) => <Button key={format} type="button" variant="outline" className={settingsButton} disabled={off} onClick={() => x.run(undefined, format)}>Export {format.toUpperCase()}</Button>)}
      </div>
    </Row>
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
        <Panel className="border-2 border-primary bg-tint">
          <Row>
            <About heading title={refused.replace(/\.$/, "")}>Your posts stay here either way.</About>
            {hasPlan && <Button asChild className={settingsButton}><Link to="/settings?tab=plan" replace>See plan and billing</Link></Button>}
          </Row>
        </Panel>
      )}
      <Panel>
        <fieldset disabled={off} className={cn("min-w-0 divide-y", refused && "opacity-50 [&_:disabled]:opacity-100")}>
          <Row>
            <label htmlFor="export-which" className="font-medium">Which posts</label>
            <Select value={which} onValueChange={(v) => { setWhich(v); x.forget(); }} disabled={off}>
              <SelectTrigger id="export-which" className={cn(settingsField, "min-w-60 max-md:h-10! max-sm:w-full")}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Everything</SelectItem>
                {x.categories.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </Row>
          <Row className="items-stretch">
            {FORMATS.map(([id, name, text]) => (
              <button key={id} type="button" aria-pressed={x.format === id} onClick={() => { x.setFormat(id); x.forget(); }} className={cn(choiceTile(x.format === id), "flex-[1_1_15rem] px-3 py-2.5")}>
                <span className="block font-medium">{name}</span>
                <span className="text-xs text-muted-foreground">{text}</span>
              </button>
            ))}
          </Row>
          <Row>
            <label className="flex min-h-8 max-md:min-h-11 items-center gap-2.5"><Checkbox checked={x.spam} onCheckedChange={(v) => x.setSpam(v === true)} disabled={off} /> Include posts blocked as spam</label>
            <Button className={cn(settingsButton, "max-sm:w-full")} disabled={off} onClick={() => x.run(chosen)}>
              {x.busy && <Loader2 className="animate-spin" />}{x.busy ? "Preparing…" : `Download ${x.format.toUpperCase()}`}
            </Button>
          </Row>
          {(x.counted || x.downloaded) && (
            <Row className={cn("rise", x.downloaded ? "font-semibold text-ok" : "text-muted-foreground")}>
              <span role="status">{x.counted ?? `Downloaded ${x.downloaded}`}</span>
            </Row>
          )}
        </fieldset>
      </Panel>
      <p className="text-xs text-muted-foreground">The file has your posts and their fields. It never has keys, tokens, secrets or the addresses people post to, so it's safe to pass on.</p>
    </>
  );
}
