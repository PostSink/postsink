// What each guide of the tour says, and what on the page each step points at. A step points at the element with
// `data-tour="<target>"` that can be seen; one with no target, or whose target can't be found, is shown in the middle.
// Every sentence here has to be true of the dashboard as it is: change it with the screen it describes.

import type { TourGuide } from "@shared/tour";

export interface TourStepContext {
  /** A phone-sized window, where the sidebar is a menu that opens over the page. */
  phone: boolean;
  /** Wide enough for the open post to be beside the list (pages/mail.tsx). */
  beside: boolean;
}

export interface TourStep {
  target?: string;
  title: string;
  /** The words, or the words for the element that was found. */
  body: string | ((el: Element | null) => string);
  /** Left out, rather than shown in the middle, when its target isn't on the page. */
  optional?: boolean;
  /** On a phone the target is in the sidebar, which the tour opens for it. */
  sidebar?: boolean;
  /** Left out when this says so, before the guide starts (so the count is right). */
  when?: (c: TourStepContext) => boolean;
}

export const GUIDES: Record<TourGuide, TourStep[]> = {
  main: [
    { title: "Your inbox is set up", body: "Here is a quick look at where things are. Use Next to go on, or Skip to close it. You can take this tour again from your account menu." },
    { target: "messages-list", title: "All Posts", body: "Everything sent to your address shows up here, newest first: forms, webhooks and scripts together. Archived posts, spam and trash have their own places." },
    { target: "reader", optional: true, when: (c) => c.beside, title: "Reading a post", body: "The post you open shows here, with what was sent and what happened to it." },
    { target: "folders", sidebar: true, title: "Folders", body: "Starred, Archived, Spam and Trash keep posts out of the way. Relay failed lists posts whose copy to email or another service didn’t go through." },
    { target: "categories", sidebar: true, title: "Categories", body: "Labels for your posts. Rules add them, or you do: pick a few posts, press Categorize, and PostSink can file every post like them." },
    { target: "inbox-settings-link", sidebar: true, title: "Inbox settings", body: "What may post here, the rules, where posts are relayed, and your categories. It stays at the bottom, with Insights." },
    { target: "search", title: "Search", body: "Search all posts, or the category you have open. Press / to jump here." },
    { target: "account", title: "Your account", body: "Account settings, notifications, the theme and help are here. So is Take the tour, to see this again." },
  ],

  inbox: [
    { target: "address", optional: true, title: "One address", body: "Forms, webhooks and scripts all post here." },
    { target: "sources", optional: true, title: "Sources", body: "Who may post. Each one proves who it is in its own way, and has its own flood limit. Anything else is refused." },
    { target: "tab-rules", title: "Rules", body: "What happens to each post, in four stages: drop it, check it, sort it into categories, and relay it." },
    { target: "tab-relays", title: "Relays", body: "Send posts on, to email, Discord, Slack, Telegram, ntfy or a webhook of your own." },
    { target: "tab-categories", title: "Categories", body: "Make, rename and delete them here. Deleting one never deletes its posts." },
    { target: "inbox-actions", title: "Pause", body: "Turns new posts away until you resume." },
  ],

  rules: [
    {
      target: "rule-stages",
      title: "Four stages, in order",
      body: "Each post passes Drop, Checks, Sort and Relay, in that order. Pick a stage to see its rules. Adding rules is up to you.",
    },
    {
      target: "rule-stage-help",
      title: "What a stage does",
      body: "Each stage says here what its rules do. In Drop and Checks the first match decides. In Sort, every matching category is added. In Relay, every matching rule applies.",
    },
    {
      target: "add-rule",
      title: "Add a rule",
      body: "A rule has a name, one or more the sources it is for, conditions on the post, and what to do when they match. You can test it on recent posts before you save it.",
    },
    {
      target: "rule-presets",
      optional: true,
      title: "Or start from a common one",
      body: "These fill in a rule for you to check and save.",
    },
    {
      target: "rule-row",
      optional: true,
      title: "Your rules",
      body: "Switch a rule off without deleting it, move it up or down, or edit it. The count shows how many posts it has matched.",
    },
  ],

  "rule-editor": [
    {
      target: "rule-name",
      title: "Name it",
      body: "A name, so you can tell your rules apart.",
    },
    {
      target: "rule-when",
      title: "When",
      body: "Pick a field, such as body.email, how to compare it, and a value. Browse fields lists the fields seen in recent posts. Add more conditions, and choose whether all of them or any one must match.",
    },
    {
      target: "rule-then",
      title: "Then",
      body: "What happens to a post that matches. It depends on the stage the rule is in.",
    },
    {
      target: "rule-test",
      title: "Test it first",
      body: "Recent posts are checked against the rule as you type, so you can see what it would match before you save.",
    },
    {
      target: "rule-save",
      title: "Save it",
      body: "Nothing changes until you save. You can switch the rule off, or delete it, later.",
    },
  ],

  relays: [
    {
      target: "relay-list",
      title: "Where posts go",
      body: "Relays send posts on from your inbox. With none, posts just stay here.",
    },
    {
      target: "add-relay",
      title: "Add a relay",
      body: "Choose email, Discord, Slack, Telegram, ntfy or a webhook. A new relay gets posts once a relay rule sends them to it, under Rules → Relay.",
    },
    {
      target: "relay-from",
      optional: true,
      title: "From and subject",
      body: "What email relays are sent from, and their subject. {{name}} in the subject puts in that field.",
    },
    {
      target: "relay-row",
      optional: true,
      title: "Each relay",
      body: "Send a test, switch it off, or remove it. A failed relay is tried again, and the post is listed under Relay failed.",
    },
  ],

  "add-relay": [
    {
      target: "relay-types",
      title: "Pick where to send",
      body: "Each kind asks only for what it needs, such as a webhook URL, or a bot and a chat. Email goes only to addresses checked in Account settings.",
    },
    {
      target: "relay-rule-note",
      title: "Then add a relay rule",
      body: "A new relay gets nothing until a relay rule sends posts to it. A rule that matches every post sends it everything.",
    },
    {
      target: "relay-submit",
      title: "Add it",
      body: "Once it is added, Test sends it a post so you can check it works.",
    },
  ],
};
