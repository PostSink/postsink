import { useState } from "react";
import { AddSource, KINDS, type Kind } from "@/components/inbox/source-drawer";
import { Endpoint, useAddress } from "@/components/source-guide";
import { SourceIcon } from "@/components/source-icon";
import type { Inbox } from "@shared/types";

/** A new account's inbox: its address is there already, so all that is left is to say what will send first. */
/** `onAdding`: a source is being added, so this has to stay up until its key has been copied, though the inbox has a source by then. */
export function Welcome({ inbox, onAdding }: { inbox: Inbox; onAdding: (on: boolean) => void }) {
  const [kind, setKind] = useState<Kind | null>(null);
  const choose = (k: Kind | null) => { setKind(k); onAdding(!!k); };
  const url = useAddress();
  return (
    <div className="rise h-full overflow-y-auto bg-card">
      <div className="mx-auto flex min-h-full max-w-[552px] flex-col justify-center px-4 py-10">
        <h1 className="text-xl leading-7 font-semibold tracking-[-0.015em]">Your inbox is ready</h1>
        <p className="mt-0.5 text-pretty text-muted-foreground">Send forms, webhooks and scripts to one address. Rules sort them into categories.</p>
        <Endpoint url={url} className="mt-5" />
        <h2 className="mt-6 mb-2.5 font-semibold">What will send first?</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {KINDS.map((k) => (
            <button key={k.kind} type="button" onClick={() => choose(k.kind)} className="flex h-10 cursor-pointer items-center gap-2 rounded-lg border bg-card px-3 font-medium outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 max-md:h-12">
              <SourceIcon type={k.icon} className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{k.title}</span>
            </button>
          ))}
        </div>
      </div>
      {kind && <AddSource inbox={inbox} start={kind} onClose={() => choose(null)} />}
    </div>
  );
}
