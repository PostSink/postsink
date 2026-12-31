import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldGroup, FieldLegend, FieldSet } from "@/components/ui/field";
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
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-lg flex-col justify-center p-4">
        <Card>
          <CardHeader><CardTitle>Your inbox is ready</CardTitle><CardDescription>Send forms, webhooks and scripts to one address. Rules sort them into categories.</CardDescription></CardHeader>
          <CardContent><FieldGroup>
            <Endpoint url={url} />
            <FieldSet>
              <FieldLegend variant="label">What will send first?</FieldLegend>
              <div className="grid grid-cols-2 gap-2">{KINDS.map((k) => <Button key={k.kind} type="button" variant="outline" onClick={() => choose(k.kind)}><SourceIcon type={k.icon} />{k.title}</Button>)}</div>
            </FieldSet>
          </FieldGroup></CardContent>
        </Card>
      </div>
      {kind && <AddSource inbox={inbox} start={kind} onClose={() => choose(null)} />}
    </div>
  );
}
