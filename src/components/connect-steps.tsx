// What an inbox nothing has been posted to shows instead of messages: how to connect it, for the kind of inbox it is.

import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Endpoint, IntegrationGuide } from "@/components/integration-guide";
import { settingsButton } from "@/components/settings-panel";
import { useInstance } from "@/lib/api";
import { cn } from "@/lib/utils";
import { fullInboxUrl, inboxAddress, type Inbox } from "@shared/types";

interface Step { title: string; text?: ReactNode; show?: ReactNode }

/** The steps for a website form, a service that sends webhooks, or a script, by what the inbox was made for. */
function stepsFor(inbox: Inbox, postBase: string, signing: boolean): Step[] {
  const address = (
    <div className="space-y-2">
      <Endpoint url={`${postBase}/${inboxAddress(inbox)}`} />
      {inbox.short && <Endpoint url={fullInboxUrl(postBase, inbox)} />}
    </div>
  );
  if (inbox.mode === "browser") {
    const sites = inbox.allowed_origins.map((o) => o.replace(/^https?:\/\//, ""));
    return [
      { title: "Add the form to your site", text: "Paste this in, or point a form you already have at the address in it.", show: <IntegrationGuide inbox={inbox} postBase={postBase} hideUrl /> },
      { title: "Check which sites may post", text: sites.length ? <>Only {sites.join(", ")} can send to this category now. Add any other site you use under Rules.</> : "Any site can send to this category now. You can limit it under Rules." },
      { title: "Fill in the form on your site", text: "What you send shows up here." },
    ];
  }
  if (inbox.kind === "webhook") {
    return [
      { title: "Copy one of this category’s addresses", text: "Short or full, both work the same.", show: address },
      { title: "Get a key or a signing secret", text: signing ? "Under Connect. Use a signing secret for GitHub, Stripe and others that ask for one, and a URL key for a service that only takes an address." : "Under Connect. Make a URL key, which becomes part of the address you give the service." },
      { title: "Add the webhook in the service", text: "Look for “Webhooks” in its settings. Paste the address, choose JSON if it asks, and pick the events you want." },
      { title: "Let the service send something", text: "The first event shows up here." },
    ];
  }
  return [
    { title: "Get a send key", text: "Under Connect. It is shown once, when it is made." },
    { title: "Post to this category", text: "From a script, a server or anything else that can make a request.", show: <IntegrationGuide inbox={inbox} postBase={postBase} /> },
    { title: "Run it", text: "What you send shows up here." },
  ];
}

export function ConnectSteps({ inbox }: { inbox: Inbox }) {
  const instance = useInstance().data?.instance;
  const postBase = instance?.post_base ?? `${instance?.base_url ?? location.origin}/inbox`;
  const steps = stepsFor(inbox, postBase, !instance?.refused?.signing);
  return (
    <div className="space-y-6">
      <ol className="space-y-6">
        {steps.map((s, i) => (
          <li key={s.title} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
            <span aria-hidden className="grid size-7 place-items-center rounded-full bg-muted text-[13px] font-semibold">{i + 1}</span>
            <div className="pt-0.5">
              <h3 className="font-semibold">{s.title}</h3>
              {s.text && <p className="mt-0.5 text-sm text-pretty text-muted-foreground">{s.text}</p>}
            </div>
            {/* On a phone the code has the whole width, rather than what is left beside the number. */}
            {s.show && <div className="col-span-2 mt-3 min-w-0 md:col-span-1 md:col-start-2">{s.show}</div>}
          </li>
        ))}
      </ol>
      <Button asChild className={cn(settingsButton, "max-md:w-full")}><Link to={`/categories/${inbox.id}?tab=connect`}>Open Connect</Link></Button>
    </div>
  );
}
