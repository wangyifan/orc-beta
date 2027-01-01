import type { ChatRow } from "../web/api.ts";

/** What the empty chat of the lead `orc-config` says to a new user, and when. It has no DOM, so that a test can run it. */

export const ABOUT = [
  "This agent sets up a lead for each domain of your work, such as a product or your infrastructure, and changes the config of orc. It writes a draft, and nothing is live before you press “Approve”.",
  "A lead is an agent that plans the work in one domain and gives the tasks to other agents, its workers.",
  "Start with an example, and change it before you send it:",
];

export interface Example {
  text: string;
  /** The part of the text that the user must change. */
  change: string;
}

export const EXAMPLES: Example[] = [
  { text: "Add a lead for ~/projects/shop", change: "~/projects/shop" },
  { text: "Let the shop lead run 3 workers", change: "shop" },
  { text: "Let the shop workers use Sonnet", change: "shop" },
];

/**
 * True if the user can write the first message now. `rows` is undefined before the page has the conversation. A command is
 * no message: after /clear, the new conversation has only that command.
 */
export function isFirstMessage(rows: Iterable<ChatRow> | undefined, isFree: boolean): boolean {
  if (!rows || !isFree) return false;
  for (const row of rows) if (row.kind !== "event" || !row.text.startsWith("/")) return false;
  return true;
}

/**
 * Puts an example into the text of the field, and returns the place of the part that the user must change. A text of the
 * user stays before it. Another example goes away, as long as the user has not changed it.
 */
export function withExample(value: string, { text, change }: Example): { value: string; start: number; end: number } {
  const isFree = value.trim() === "" || EXAMPLES.some((example) => example.text === value);
  const before = isFree ? "" : `${value}\n\n`;
  const start = before.length + text.indexOf(change);
  return { value: before + text, start, end: start + change.length };
}
