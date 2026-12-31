// What each guide of the tour says, and what on the page each step points at. A step points at the element with
// `data-tour="<target>"` that can be seen; one with no target, or whose target can't be found, is shown in the middle.
// Every sentence here has to be true of the dashboard as it is: change it with the screen it describes.

import type { TourGuide } from "@shared/tour";

export interface TourStepContext {
  /** A phone-sized window, where the sidebar is a menu that opens over the page. */
  phone: boolean;
  /** Whether one inbox is chosen (rather than all of them). */
  inbox: boolean;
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
    {
      title: "Your first category is ready",
      body: "Here is a quick look at where things are. Use Next to go on, or Skip to close it. You can take this tour again from your account menu.",
    },
    {
      target: "messages-list",
      title: "Messages",
      body: "Everything posted to any of your categories shows up here, newest first. Unread shows only what you haven’t opened yet.",
    },
    {
      target: "reader",
      optional: true,
      when: (c) => !c.phone, // on a phone the message opens in place of the list
      title: "Reading a message",
      body: (el) => el?.hasAttribute("data-connect")
        ? "The message you open shows here, with the fields that were sent. Until this category gets its first message, the steps to connect it are here."
        : "The message you open shows here, with the fields that were sent.",
    },
    {
      target: "inbox-switcher",
      sidebar: true,
      title: "Your categories",
      body: "Everything lands in one inbox. Pick a category to see only its messages, pick it again to see all of them, or add a new one with +.",
    },
    {
      target: "folders",
      sidebar: true,
      title: "Folders",
      body: "Starred, Archived, Spam and Trash keep messages out of the way. Relay failed lists messages whose copy to email or another service didn’t go through. Insights shows how much came in, what was blocked and how each relay did.",
    },
    {
      target: "inbox-settings-link",
      sidebar: true,
      optional: true,
      when: (c) => c.inbox,
      title: "Category settings",
      body: "How to send to this category, its rules, where its messages are relayed, and its limits. None of it is required: messages are already saved here.",
    },
    {
      target: "search",
      title: "Search",
      body: "Search the messages of the category you picked, or of all of them.",
    },
    {
      target: "account",
      title: "Your account",
      body: "Account settings, notifications, the theme and help are here. So is Take the tour, to see this again.",
    },
  ],

  inbox: [
    {
      target: "inbox-tabs",
      title: "Category settings",
      body: "Everything about this category is on these four tabs. Setting them up is optional: messages are saved without any of it.",
    },
    {
      target: "tab-connect",
      title: "Connect",
      body: "The address to send messages to, how to add it to your site or service, and the keys that let it in.",
    },
    {
      target: "tab-rules",
      title: "Rules",
      body: "Decide what happens to each message: drop it, turn it away with a reason, mark it as spam or archive it, or choose which relays it goes to.",
    },
    {
      target: "tab-relays",
      title: "Relays",
      body: "Send messages on, to email, Discord, Slack, Telegram, ntfy or a webhook of your own.",
    },
    {
      target: "tab-settings",
      title: "Settings",
      body: "The name, how long messages are kept, the flood limit, exporting messages, and deleting the category.",
    },
    {
      target: "inbox-actions",
      title: "Pause or go back",
      body: "Pause turns new messages away until you resume the category. Open messages goes back to its messages.",
    },
  ],

  rules: [
    {
      target: "rule-stages",
      title: "Four stages, in order",
      body: "Each message passes Drop, Checks, Spam & archive and Relay, in that order. Pick a stage to see its rules. Adding rules is up to you.",
    },
    {
      target: "rule-stage-help",
      title: "What a stage does",
      body: "Each stage says here what its rules do. In the first three, rules are checked from the top and the first match decides. In Relay, every matching rule applies.",
    },
    {
      target: "add-rule",
      title: "Add a rule",
      body: "A rule has a name, one or more conditions on the message, and what to do when they match. You can test it on recent messages before you save it.",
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
      body: "Switch a rule off without deleting it, move it up or down, or edit it. The count shows how many messages it has matched.",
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
      body: "Pick a field, such as body.email, how to compare it, and a value. Browse fields lists the fields seen in recent messages. Add more conditions, and choose whether all of them or any one must match.",
    },
    {
      target: "rule-then",
      title: "Then",
      body: "What happens to a message that matches. It depends on the stage the rule is in.",
    },
    {
      target: "rule-test",
      title: "Test it first",
      body: "Recent messages are checked against the rule as you type, so you can see what it would match before you save.",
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
      title: "Where messages go",
      body: "Relays send messages on from this category. With none, messages just stay here.",
    },
    {
      target: "add-relay",
      title: "Add a relay",
      body: "Choose email, Discord, Slack, Telegram, ntfy or a webhook. A new relay gets messages once a relay rule sends them to it, under Rules → Relay.",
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
      body: "Send a test, switch it off, or remove it. A failed relay is tried again, and the message is listed under Relay failed.",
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
      body: "A new relay gets nothing until a relay rule sends messages to it. A rule that matches every message sends it everything.",
    },
    {
      target: "relay-submit",
      title: "Add it",
      body: "Once it is added, Test sends it a message so you can check it works.",
    },
  ],
};
