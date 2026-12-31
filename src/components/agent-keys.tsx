import { useState } from "react";
import { RiDeleteBinLine } from "@remixicon/react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { FieldDescription } from "@/components/ui/field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CodeBlock } from "@/components/copy-button";
import { Once } from "@/components/inbox/source-drawer";
import { About, Panel, Row } from "@/components/settings-panel";
import { api, timeAgo, useAgentKeys, useApiMutation } from "@/lib/api";

/** Keys an AI agent sets the inbox up with, and how to give it one. */
export function AgentKeys({ base }: { base: string }) {
  const { data } = useAgentKeys();
  const keys = data?.keys ?? [];
  const [fresh, setFresh] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<string | null>(null);
  const create = useApiMutation(() => api<{ agent_key: string }>("/agent-keys", { method: "POST", body: { name: `Agent key ${keys.length + 1}` } }), [["agent-keys"]]);
  const remove = useApiMutation((id: string) => api(`/agent-keys/${id}`, { method: "DELETE" }), [["agent-keys"]]);
  const url = `${base}/v1/mcp`;
  const auth = `Bearer ${fresh ?? "YOUR_AGENT_KEY"}`;
  const add = async () => {
    try { setFresh((await create.mutateAsync(undefined as never)).agent_key); } catch (e) { toast.error((e as Error).message); }
  };
  return (
    <>
      <Panel>
        <Row>
          <About title="Agent keys">A key can change your setup and add relays, so keep it private. It can't open your posts, but trying a rule shows it the titles and some fields of recent ones.</About>
          <Button disabled={!data || create.isPending} onClick={add}>New key</Button>
        </Row>
        {fresh && <Once title="Agent key" value={fresh} label="key" />}
        {data && !keys.length && <FieldDescription>No keys yet, so no agent can connect.</FieldDescription>}
        {keys.map((k) => (
          <Row key={k.id}>
            <About title={<>{k.name} <code>{k.prefix}…</code></>}>Last used {timeAgo(k.last_used_at)}</About>
            <Button variant="ghost" size="icon-sm" aria-label={`Revoke ${k.name}`} onClick={() => setRevoke(k.id)}><RiDeleteBinLine /></Button>
          </Row>
        ))}
      </Panel>
      <Tabs defaultValue="claude">
        <TabsList><TabsTrigger value="claude">Claude Code</TabsTrigger><TabsTrigger value="cursor">Cursor</TabsTrigger></TabsList>
        <TabsContent value="claude"><CodeBlock title="shell" code={`claude mcp add --transport http postsink ${url} \\\n  --header "Authorization: ${auth}"`} /></TabsContent>
        <TabsContent value="cursor"><CodeBlock title="mcp.json" code={JSON.stringify({ mcpServers: { postsink: { url, headers: { Authorization: auth } } } }, null, 2)} /></TabsContent>
      </Tabs>
      <AlertDialog open={!!revoke} onOpenChange={(o) => !o && setRevoke(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Revoke this key?</AlertDialogTitle><AlertDialogDescription>An agent using it is refused at once. What it set up stays.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={async () => { const id = revoke!; setRevoke(null); try { await remove.mutateAsync(id); setFresh(null); toast.success("Key revoked"); } catch (e) { toast.error((e as Error).message); } }}>Revoke</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
