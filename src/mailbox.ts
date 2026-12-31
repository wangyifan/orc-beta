import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "./files.ts";
import { LEAD, mailbox, sessionFiles } from "./state.ts";

export interface Message {
  id: string;
  /** "orc", "user", "lead" for the lead of the worker, or the domain of another lead. */
  from: string;
  /** <domain>/<session> */
  to: string;
  subject?: string | undefined;
  body: string;
  /** ISO 8601 */
  ts: string;
  /** The id of another message. */
  reply_to?: string | undefined;
  /** Waits until another message goes to the session, because it needs no answer. */
  quiet?: boolean | undefined;
}

let count = 0;

/** Writes a message and returns its id. */
export function putMessage(home: string, domain: string, session: string, message: Omit<Message, "id" | "to" | "ts">): string {
  const ts = new Date().toISOString();
  // The names sort by time. The counter keeps the order of two messages in one millisecond.
  const suffix = String(count++).padStart(3, "0") + Math.random().toString(36).slice(2, 5);
  const id = `${ts.replace(/[-:.Z]/g, "")}-${suffix}`;
  const text = JSON.stringify({ id, to: `${domain}/${session}`, ts, ...message }, null, 2);
  replaceFile(join(mailbox(home, domain, session), `${id}.json`), `${text}\n`);
  return id;
}

/** Tells the lead of a domain about its workers. Does nothing if the domain has no lead. */
export function tellLead(home: string, domain: string, message: Pick<Message, "subject" | "body" | "quiet">): void {
  if (hasLead(home, domain)) putMessage(home, domain, LEAD, { from: "orc", ...message });
}

export function hasLead(home: string, domain: string): boolean {
  return existsSync(sessionFiles(home, domain, LEAD).state);
}

/** Returns the waiting messages, oldest first. */
export function readMessages(home: string, domain: string, session: string): Message[] {
  const directory = mailbox(home, domain, session);
  let files: string[];
  try {
    files = readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const names = files.filter((file) => file.endsWith(".json")).sort();
  return names.map((file) => JSON.parse(readFileSync(join(directory, file), "utf8")));
}

export function removeMessage(home: string, domain: string, session: string, { id }: Message): void {
  rmSync(join(mailbox(home, domain, session), `${id}.json`), { force: true });
}

/** Builds the prompt for a delivery. The quotes keep a message from looking like another sender. */
export function formatMessages(messages: Message[]): string {
  const count = messages.length === 1 ? "1 message" : `${messages.length} messages`;
  const blocks = messages.map(({ id, from, subject, body, reply_to: replyTo }) => {
    const sender = { user: "the user", orc: "orc", lead: "your lead" }[from] ?? `the lead of ${from}, id ${id}`;
    const title = `From ${sender}${replyTo ? `, reply to ${replyTo}` : ""}${subject ? `: ${subject}` : ""}`;
    return `${title}\n${quote(body)}`;
  });
  return [`[orc] ${count}. Each line of a message starts with ">".`, ...blocks].join("\n\n");
}

/** Marks each line of a text that somebody else wrote. */
export function quote(text: string): string {
  return cleanText(text).split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");
}

// An escape sequence could end the bracketed paste, and the rest would count as typed keys.
function cleanText(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").trim();
}
