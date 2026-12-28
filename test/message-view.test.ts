import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { githubView, payloadStats, scalarFacts, searchPayload, sourceOf, toData, type Fields } from "../shared/message-view";
import { formatOf, previewOf as listPreview } from "../src/lib/message";
import type { MessageRecord } from "../shared/types";
import { previewOf } from "../worker/storage";
import { eventOf, viewRow, type SourceRow } from "../worker/view";
import { getInboxById } from "../worker/inboxes";
import { ingest } from "../worker/routes/ingest";
import { migrate } from "../worker/schema";
import { seal } from "../worker/secret-box";
import type { Env } from "../worker/env";
import { DEFAULT_SUBJECT } from "../worker/inboxes";
import { sqliteD1 } from "./helpers/d1";

const nested = (o: Record<string, unknown>): Fields => Object.entries(o).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v, null, 2)]);
const repository = { id: 1, full_name: "octo/app", html_url: "https://github.com/octo/app" };
const sender = { login: "octocat", id: 2 };
const issue = { html_url: "https://github.com/octo/app/issues/12", number: 12, title: "Crash on start", state: "open", labels: [{ name: "bug" }], body: "It fails.\nEvery time." };
const opened = nested({ action: "opened", issue, repository, sender });
const msg = (payload: Fields, extra: Partial<MessageRecord> = {}) => ({ payload, subject: "", inbox_kind: "webhook", auth_via: "signature", ...extra }) as MessageRecord;

describe("what a message is", () => {
  it("tells a person's message, a GitHub event, structured data and plain fields apart", () => {
    expect(sourceOf(msg([["message", '{"a":1}']], { auth_via: "origin", inbox_kind: "generic" }))).toBe("form");
    expect(sourceOf(msg(opened, { event: "github:issues" }))).toBe("github");
    expect(eventOf({ "x-shopify-topic": "orders/create" }, "signature")).toBe("shopify:orders/create");
    expect(eventOf({ "x-shopify-topic": "orders/create" }, "origin")).toBeNull();
    // Anyone can fake GitHub's headers on a public form.
    expect(sourceOf(msg(opened, { auth_via: "origin", event: "github:issues", user_agent: "GitHub-Hookshot/abc" }))).toBe("form");
    expect(sourceOf(msg(opened, { user_agent: "GitHub-Hookshot/abc" }))).toBe("github");
    expect(sourceOf(msg(nested({ run: { id: 1 } })))).toBe("data");
    expect(sourceOf(msg([["title", "Nightly"], ["message", "All passed"]]))).toBe("text");
    expect(sourceOf(msg([["note", '{"a":1}']], { content_type: "form" }))).toBe("text"); // typed into a form post
    expect(sourceOf(msg([["report", '{\n  "a": "trunc\n… [cut: 9 more characters not stored]']]))).toBe("text");
  });

  it("puts the structure back", () => {
    expect(toData(opened).find(([k]) => k === "issue")![1]).toMatchObject({ number: 12 });
  });
});

describe("GitHub events", () => {
  it("names an issue and shows what was written", () => {
    expect(githubView({ payload: opened, event: "github:issues" })).toMatchObject({
      title: "Issue opened: #12 Crash on start", actor: "octocat", repo: "octo/app", url: issue.html_url, body: issue.body,
      facts: [["Repository", "octo/app"], ["Event", "issues"], ["State", "open"], ["Labels", "bug"]],
    });
  });

  it("works out the event for messages stored without the header", () => {
    expect(githubView({ payload: nested({ zen: "Keep it simple.", hook_id: "1", repository, sender }) }).title).toBe("Webhook connected: octo/app");
    const push = githubView({ payload: nested({ ref: "refs/heads/main", commits: [{ message: "Fix\n\ndetails" }, { message: "Docs" }], compare: "https://github.com/octo/app/compare/a...b", repository }) });
    expect(push).toMatchObject({ title: "2 commits pushed to main", body: "• Fix\n• Docs", url: "https://github.com/octo/app/compare/a...b" });
    expect(githubView({ payload: [["payload", JSON.stringify({ action: "opened", issue, repository })]] }).title).toBe("Issue opened: #12 Crash on start");
  });

  it("only offers links to github.com", () => {
    expect(githubView({ payload: nested({ action: "opened", issue: { ...issue, html_url: "https://evil.example/x" } }), event: "github:issues" }).url).toBe("");
  });

  it("still says something useful from a long message's list preview", async () => {
    const long = nested({ action: "opened", issue: { ...issue, body: "word ".repeat(2000) }, repository, sender });
    const preview = previewOf(long);
    const m = msg(preview, { event: "github:issues", subject: "New message" });
    expect(githubView(m).body).toMatch(/word word/);
    expect(githubView(m).title).toContain("Crash on start");
  });

  it("is given a subject when it arrives, with the type recorded", async () => {
    const { d1, raw } = sqliteD1();
    await migrate(d1);
    const env = { DB: d1 } as unknown as Env;
    const secret = "github-signing-secret-value";
    raw.prepare(`INSERT INTO mappings (id, slug, name, mode, kind, sender_email, sender_domain, receiver_email, signing_scheme, signing_secret, subject_template, verified_at, created_at, updated_at)
      VALUES ('I', 'slug', 'Issues', 'server', 'webhook', '', '', '', 'github', ?, ?, 0, 1, 1)`).run(await seal(env, secret, "signing:I"), DEFAULT_SUBJECT);
    const body = new URLSearchParams({ payload: JSON.stringify({ action: "opened", issue, repository, sender }) }).toString();
    const ctx = { waitUntil: (p: Promise<unknown>) => void p.catch(() => {}), passThroughOnException() {} } as unknown as ExecutionContext;
    const res = await ingest.request("/send/slug", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-github-event": "issues", "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` }, body }, env, ctx);
    expect(res.status).toBe(200);
    const row = raw.prepare("SELECT * FROM messages").get() as unknown as SourceRow;
    // Stored as it was sent (still form-encoded); the subject and type are worked out when it is read.
    expect([row.body, row.subject, row.content_type]).toEqual([body, "", null]);
    const inbox = (await getInboxById(env, "I"))!;
    expect(await viewRow({} as never, row, inbox)).toMatchObject({ subject: "[Issues] Issue opened: #12 Crash on start", content_type: "json", event: "github:issues" });
  });
});

describe("what the message page shows about an event", () => {
  it("sums up a merged pull request", () => {
    const pull_request = { number: 142, title: "Add retry queue", state: "closed", merged: true, html_url: "https://github.com/octo/app/pull/142", body: "Retries relays.", user: { login: "mira" }, merged_by: { login: "alex" }, head: { ref: "relay-retries" }, base: { ref: "main" }, additions: 312, deletions: 48, changed_files: 9, commits: 4, comments: 3, review_comments: 7 };
    const v = githubView({ payload: nested({ action: "closed", number: 142, pull_request, repository, sender }), event: "github:pull_request" });
    expect(v.title).toBe("Pull request merged: #142 Add retry queue");
    expect(v.status).toEqual({ label: "merged", tone: "success" });
    expect(v.summary).toEqual({ kind: "pull_request", head: "relay-retries", base: "main", author: "mira", mergedBy: "alex", additions: 312, deletions: 48, files: 9, commits: 4, comments: 3, reviewComments: 7 });
  });

  it("lists a push's commits with their short ids, authors and files", () => {
    const commits = [
      { id: "5d2b8e1f0c3a", message: "Add queue\n\nmore", timestamp: "2026-12-12T14:21:09+05:30", author: { name: "Mira Shah", username: "mira" }, added: ["a.ts"], removed: [], modified: ["b.ts", "c.ts"] },
      { id: "8e4c1a7b3d5f", message: "Docs", author: { username: "mira" } },
    ];
    const v = githubView({ payload: nested({ ref: "refs/heads/main", before: "3f2a1c9e8b10", after: "8e4c1a7b3d5f", commits, pusher: { name: "mira" }, compare: "https://github.com/octo/app/compare/a...b", repository, sender }), event: "github:push" });
    expect(v.summary).toEqual({
      kind: "push", branch: "main", pusher: "mira", total: 2, before: "3f2a1c9", after: "8e4c1a7",
      commits: [{ sha: "5d2b8e1", message: "Add queue", author: "Mira Shah", time: "2026-12-12T14:21:09+05:30", files: 3 }, { sha: "8e4c1a7", message: "Docs", author: "mira", time: "", files: null }],
    });
  });

  it("says how a workflow run went, and colours a failure", () => {
    const workflow_run = { name: "CI", head_branch: "main", head_sha: "a81d0e4c2b77", run_number: 418, run_attempt: 1, status: "completed", conclusion: "failure", event: "push", run_started_at: "2026-12-12T09:02:04Z", updated_at: "2026-12-12T09:05:16Z", actor: { login: "mira" }, path: ".github/workflows/ci.yml", head_commit: { message: "Mark a relay failed\n\nbody" }, html_url: "https://github.com/octo/app/actions/runs/1" };
    const v = githubView({ payload: nested({ action: "completed", workflow_run, repository, sender }), event: "github:workflow_run" });
    expect(v.title).toBe("CI failure: main");
    expect(v.status).toEqual({ label: "failure", tone: "danger" });
    expect(v.summary).toEqual({ kind: "workflow_run", name: "CI", conclusion: "failure", number: 418, attempt: 1, seconds: 192, sha: "a81d0e4", commit: "Mark a relay failed", trigger: "push", actor: "mira", path: ".github/workflows/ci.yml" });
    expect(githubView({ payload: nested({ action: "completed", workflow_run: { ...workflow_run, conclusion: "cancelled" }, repository }), event: "github:workflow_run" }).status).toBeNull();
  });

  it("says what a comment was on", () => {
    const comment = { body: "Seen it again.", user: { login: "jo" }, html_url: "https://github.com/octo/app/issues/12#c1", reactions: { total_count: 2 } };
    expect(githubView({ payload: nested({ action: "created", issue: { ...issue, comments: 4 }, comment, repository, sender }), event: "github:issue_comment" }).summary)
      .toEqual({ kind: "comment", author: "jo", on: "issue #12", title: "Crash on start", state: "open", comments: 4, reactions: 2 });
    expect(githubView({ payload: nested({ action: "created", issue: { ...issue, pull_request: { url: "x" } }, comment, repository }), event: "github:issue_comment" }).summary).toMatchObject({ on: "pull request #12" });
  });

  it("keeps the old layout when a payload was cut short when stored", () => {
    const v = githubView({ payload: [["ref", "refs/heads/main"], ["commits", '[\n  {\n    "id": "abc… [cut: 9000 more characters not stored]']] });
    expect(v.summary).toBeNull();
  });
});

describe("the payload viewer", () => {
  const data = { title: "checkout-api is down", level: "error", check: { name: "health", url: "https://api.example/health" }, regions: [{ name: "fra", status: 503 }, { name: "sin", status: 200 }], note: "a\nb" };

  it("finds keys and values at any depth, with where they are", () => {
    expect(searchPayload(data, "503")).toEqual([{ path: "regions[0].status", value: 503 }]);
    expect(searchPayload(data, "NAME").map((h) => h.path)).toEqual(["check.name", "regions[0].name", "regions[1].name"]);
    expect(searchPayload(data, "  ")).toEqual([]);
    expect(searchPayload({ list: Array.from({ length: 100 }, (_, i) => i) }, "list", 60)).toHaveLength(0); // array items have no key of their own
    expect(searchPayload({ list: Array.from({ length: 100 }, () => "x") }, "x")).toHaveLength(60);
  });

  it("says how big a payload is", () => {
    expect(payloadStats(data)).toEqual({ bytes: JSON.stringify(data).length, keys: 5, values: 9 });
  });

  it("picks the top-level values that read on their own as facts", () => {
    expect(scalarFacts(Object.entries(data))).toEqual([["title", "checkout-api is down"], ["level", "error"]]);
  });
});

describe("list rows", () => {
  // A row says what arrived by its format alone, never who sent it.
  const row = (payload: [string, string][], content_type: string | null, inbox_kind = "webhook") => ({ payload, content_type, inbox_kind }) as never;

  it("shows a JSON body's first plain fields, and never a blob of JSON", () => {
    expect(listPreview(msg(nested({ status: "ok", body: { a: 1 }, n: 3, x: true, y: "late" }), { content_type: "json" }))).toBe("status: ok · n: 3 · x: true");
    expect(listPreview(msg(nested({ body: { a: 1 }, list: [1] }), { content_type: "json" }))).toBe("2 keys");
  });

  it("shows a form's first fields", () => {
    expect(listPreview(row([["name", "Ada"], ["email", "ada@example.com"], ["message", "Hello\nthere"], ["a", "1"], ["b", "2"]], "form", "form"))).toBe("name: Ada · email: ada@example.com · message: Hello there · a: 1");
  });

  it("shows plain text line by line", () => {
    expect(listPreview(row([["text", "deploy finished\n\n  in 41s  "]], "text"))).toBe("deploy finished · in 41s");
  });

  it("tells the format of a message stored before it was recorded", () => {
    expect(formatOf(row([["text", "hi"]], null))).toBe("text");
    expect(formatOf(row([["a", "1"]], null, "form"))).toBe("form");
    expect(formatOf(row([["a", "1"]], null))).toBe("json");
  });
});
