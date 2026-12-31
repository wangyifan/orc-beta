import type { DomainView } from "../web/api.ts";
import { domainLabel, domainLabelWithId, labelOfName, leadOf } from "./status.ts";

/** Decides when "@" in the text field of the chat opens the list of leads, and what happens after that. It has no DOM, so that a test can run it. */

/** An "@" with the letters between it and the cursor. */
export interface Mention {
  start: number;
  /** The place of the cursor. */
  end: number;
  query: string;
}

/** Finds the "@" that the user writes now: at the start of the text or after a space. A name can have several words, but no line break. */
export function mentionAt(text: string, cursor: number): Mention | undefined {
  const before = text.slice(0, cursor);
  const start = before.lastIndexOf("@");
  if (start < 0 || !/(^|\s)$/.test(before.slice(0, start))) return undefined;
  const query = before.slice(start + 1);
  return /^\s|\n/.test(query) ? undefined : { start, end: cursor, query };
}

const plain = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ");

/** The leads for the list, in the order of the left column. `session` is the open one, and it does not get mail from itself. */
export function findLeads(domains: DomainView[], query: string, session: string): DomainView[] {
  const wanted = plain(query);
  return domains.filter((domain) => leadOf(domain).id !== session && [domainLabel(domain), domain.name].some((name) => plain(name).includes(wanted)));
}

/** The lead that Enter picks: one with exactly this name, or one that begins with it. The order of the list alone would give "My Web Shop" for "web". */
export function bestLead(leads: DomainView[], query: string): DomainView | undefined {
  const wanted = plain(query);
  const names = (domain: DomainView) => [plain(domainLabel(domain)), plain(domain.name)];
  return leads.find((lead) => names(lead).includes(wanted)) ?? leads.find((lead) => names(lead).some((name) => name.startsWith(wanted))) ?? leads[0];
}

/** Takes the "@" and its letters out of the text. Of the spaces around them, one stays. */
export function withoutMention(text: string, { start, end }: Mention): { text: string; cursor: number } {
  const [before, after] = [text.slice(0, start), text.slice(end)];
  return { text: before + (/(^|\s)$/.test(before) ? after.replace(/^ /, "") : after), cursor: start };
}

/** What the page calls a recipient. Two domains can have the same display name, and then the id tells them apart. */
export function recipientLabel(name: string, domains: DomainView[]): string {
  const label = labelOfName(name, domains);
  const isShared = domains.some((other) => other.name !== name && plain(domainLabel(other)) === plain(label));
  return isShared ? domainLabelWithId(domains.find((domain) => domain.name === name) ?? { name }) : label;
}

export function joinNames(names: string[]): string {
  return names.length < 2 ? names.join() : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** Says why a message waits. Undefined if the daemon delivers it as soon as the lead is idle. */
export function waitText(to: string[], domains: DomainView[], hasDaemon: boolean): string | undefined {
  const off = to.filter((name) => {
    const domain = domains.find((domain) => domain.name === name);
    return domain !== undefined && leadOf(domain).status === "exited";
  });
  const reasons = [
    ...(off.length > 0 ? [`${joinNames(off.map((name) => recipientLabel(name, domains)))} ${off.length === 1 ? "does" : "do"} not run`] : []),
    ...(hasDaemon ? [] : [`${off.length > 0 ? "the" : "The"} daemon does not run`]),
  ];
  if (reasons.length === 0) return undefined;
  return `${joinNames(reasons)}, so the message waits${hasDaemon ? ` until ${off.length === 1 ? "it starts" : "they start"}` : ""}.`;
}

export interface Delivery {
  sent: string[];
  failed: { to: string; reason: string }[];
}

/** Sends the message to one lead after the other. An error for one of them does not stop the others. */
export async function deliver(to: string[], send: (to: string) => Promise<void>): Promise<Delivery> {
  const delivery: Delivery = { sent: [], failed: [] };
  for (const name of to) {
    try {
      await send(name);
      delivery.sent.push(name);
    } catch (error) {
      delivery.failed.push({ to: name, reason: (error as Error).message });
    }
  }
  return delivery;
}
