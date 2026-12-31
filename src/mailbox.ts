import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "./files.ts";
import { LEAD, mailbox, sessionFiles } from "./state.ts";
import { chatId, chatName } from "./web/quotes.ts";

export interface Message {
  id: string;
  /** "orc", "user", "lead" for the lead of the worker, or the domain of another lead. */
  from: string;
  /** <domain>/<session> */
  to: string;
  subject?: string | undefined;
  /** The session in whose chat on the page the user wrote it, as <domain>/<session>. Only for a message of the user. */
  chat?: string | undefined;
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
  const blocks = messages.map(({ id, from, subject, chat, body, reply_to: replyTo }) => {
    const sender = { user: "the user", orc: "orc", lead: "your lead" }[from] ?? `the lead of ${from}, id ${id}`;
    const origin = from === "user" && chat !== undefined ? `, written in the chat of ${chatName(chat)}` : "";
    const title = `From ${sender}${replyTo ? `, reply to ${replyTo}` : ""}${origin}${subject ? `: ${subject}` : ""}`;
    return `${title}\n${quote(body)}`;
  });
  return [`[orc] ${count}. Each line of a message starts with ">".`, ...blocks].join("\n\n");
}

const DELIVERY = /^\[orc\] (\d+) messages?\. Each line of a message starts with ">"\.$/;
/** A chat is `<domain>` for a lead, and `<domain>/<session>` for a worker. */
const FROM_USER = /^From the user(?:, reply to \S+)?(?:, written in the chat of ([a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)?))?(?:: (.+))?$/;

/**
 * The opposite of `formatMessages`, for a delivery that has only messages of the user. Undefined for all others. The title
 * of a message decides who wrote it. All lines of a body start with ">", so no body can bring a title.
 */
export function readUserMessages(prompt: string): Pick<Message, "chat" | "subject" | "body">[] | undefined {
  // Claude Code can add or remove empty lines.
  const [first = "", ...lines] = prompt.split("\n").filter((line) => line.trim() !== "");
  const count = Number(DELIVERY.exec(first.trimEnd())?.[1]);
  const messages: { chat?: string; subject?: string; lines: string[] }[] = [];
  for (const line of lines) {
    if (line.startsWith(">")) {
      const message = messages.at(-1);
      if (!message) return undefined;
      message.lines.push(line.replace(/^> ?/, ""));
      continue;
    }
    const title = FROM_USER.exec(line.trimEnd());
    if (!title) return undefined;
    const [, chat, subject] = title;
    messages.push({ ...(chat !== undefined && { chat: chatId(chat) }), ...(subject !== undefined && { subject }), lines: [] });
  }
  if (messages.length !== count || messages.some(({ lines }) => lines.length === 0)) return undefined;
  return messages.map(({ lines, ...message }) => ({ ...message, body: lines.join("\n") }));
}

/** Marks each line of a text that somebody else wrote. */
export function quote(text: string): string {
  return cleanText(text).split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");
}

// An escape sequence could end the bracketed paste, and the rest would count as typed keys.
function cleanText(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").trim();
}
