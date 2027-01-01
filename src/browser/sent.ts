import type { ChatFile, ChatQuote, ChatRow, PromptRow, QueuedView } from "../web/api.ts";
import { shortQuote } from "../web/quotes.ts";

/** Before this time, a prompt that is not in the transcript is normal: Claude Code writes it about 0.3 s after the click. */
export const LATE_MS = 10_000;
/** Claude Code can begin with a prompt that waited for the end of the turn. This is enough time for its row. */
export const SETTLE_MS = 2_000;
/** The row of a prompt that waited can have the time of its click, which is a little before the time of its place in the queue. */
const QUEUE_MS = 5_000;
/** The server cuts a text at 20,000 characters and adds a note. The start is enough to know a prompt again. */
const COMPARED = 5_000;

/** A prompt that the page shows before the transcript has it. */
export interface SentPrompt {
  /** Below 0, because the rows of the transcript begin with 0. */
  readonly id: number;
  readonly text: string;
  files: ChatFile[];
  readonly quotes: ChatQuote[];
  /** The time of the last row that the page knew when it sent the prompt. Only a later row can be this prompt. */
  after: string;
  /** True if a turn ran at the click. Then the prompt waits in the queue of Claude Code. */
  readonly isQueued: boolean;
  /** The time when the server had sent the prompt, in ms. Absent before that. */
  sent?: number;
}

/** What the page shows for a prompt without a row in the transcript. "queued" has an icon and no words. */
export type SentState = "sending" | "queued" | "late";
export type SentRow = ChatRow & PromptRow & { sent: SentState };

type Known = Pick<PromptRow, "text" | "files" | "quotes">;

/** The text as it is after its way: Claude Code replaces tabs, orc cuts the ends, and both can add or remove line breaks. */
const essence = (text: string) => text.replace(/<\/?pasted_content[^>]*>|\s+/g, "").slice(0, COMPARED);

/** True if both are the same prompt at two places of its way. */
function isSame(a: Known, b: Known): boolean {
  const count = (list: unknown[] | undefined) => list?.length ?? 0;
  return essence(a.text) === essence(b.text) && count(a.files) === count(b.files) && count(a.quotes) === count(b.quotes);
}

/**
 * The prompts of one session that the page has sent and that the transcript does not have yet, neither as a row nor in the
 * queue of Claude Code. It decides which one is which prompt. It has no DOM, so that a test can run it. After a reload it
 * is empty, and the transcript has all.
 */
export class SentPrompts {
  private waiting: SentPrompt[] = [];
  /** The time of the last row that the page got. ISO 8601 times of the same clock, so the text tells which one is later. */
  private latest = "";
  /** What waits in the queue of Claude Code, as the server told it last. */
  private queued: QueuedView[] = [];
  private count = 0;

  add(text: string, files: ChatFile[] = [], quotes: ChatQuote[] = [], isQueued = false): SentPrompt {
    // As Claude Code writes it: each tab becomes four spaces. So the box keeps its width when the row takes its place.
    const prompt = { id: -++this.count, text: text.replaceAll("\t", "    ").trim(), files, quotes, isQueued, after: this.latest };
    this.waiting.push(prompt);
    return prompt;
  }

  remove(prompt: SentPrompt): void {
    this.waiting = this.waiting.filter((other) => other !== prompt);
  }

  /**
   * Takes the new rows of the chat, or all rows after a new connection, and all that waits in the queue. Removes each
   * prompt that is one of them. One of them stands for one prompt only, so two equal prompts need two.
   */
  confirm(rows: ChatRow[], queued: QueuedView[] = []): void {
    const before = [...this.queued];
    const isNew = ({ id, time }: QueuedView) => !this.queued.some((old) => old.id === id && old.time === time);
    const news: (PromptRow & { time: string })[] = [];
    for (const row of rows) {
      // Mail of the user looks like a prompt, but it never came from this text field.
      if (row.kind !== "prompt" || row.from !== "user" || row.mail) continue;
      const { time = "" } = row;
      // It waited until now, so its prompt is not here any more.
      const known = before.findIndex(({ time: since, prompt }) => prompt && isSame(prompt, row) && Date.parse(time) > Date.parse(since) - QUEUE_MS);
      if (known >= 0) before.splice(known, 1);
      else news.push({ ...row, time });
    }
    for (const { time, prompt } of queued.filter(isNew)) if (prompt?.from === "user") news.push({ ...prompt, time });
    this.queued = queued;
    const others: string[] = [];
    for (const row of news) {
      const found = this.waiting.find((prompt) => row.time > prompt.after && isSame(prompt, row));
      if (found) this.take(found, row.time);
      else others.push(row.time);
    }
    // A text can change on its way in a manner that nobody knows. A row too much for a moment is better than a prompt that stands there twice.
    const [prompt, ...more] = this.waiting;
    const later = others.filter((time) => prompt && time > prompt.after);
    if (prompt && more.length === 0 && later.length === 1) this.take(prompt, later[0]!);
    for (const { time = "" } of [...rows, ...queued]) if (time > this.latest) this.latest = time;
  }

  get size(): number {
    return this.waiting.length;
  }

  /** The prompts in the queue whose text Claude Code does not tell. During a compaction, a prompt of the page is one of them. */
  get unknown(): number {
    return this.queued.filter(({ prompt }) => !prompt).length;
  }

  /**
   * True if the transcript will not get the prompts any more: the session is free since `freeSince`, and all of them are
   * late. One that is not late yet holds up the others, so that they come back together and in their order.
   */
  areLost(now: number, freeSince: number): boolean {
    return this.waiting.length > 0 && this.unknown === 0 && now - freeSince >= SETTLE_MS && this.waiting.every((prompt) => isLate(prompt, now));
  }

  /** Removes the lost prompts and returns them, oldest first. The caller must know all rows of the transcript. */
  takeLost(now: number, freeSince: number): SentPrompt[] {
    if (!this.areLost(now, freeSince)) return [];
    const lost = this.waiting;
    this.waiting = [];
    return lost;
  }

  /** The rows for the end of the chat. */
  rows(now: number): SentRow[] {
    const { unknown } = this;
    return this.waiting.map((prompt, i): SentRow => {
      const { id, text, files, quotes, isQueued } = prompt;
      const sent = i < unknown ? "queued" : isLate(prompt, now) ? "late" : isQueued ? "queued" : "sending";
      return { id, kind: "prompt", from: "user", text, ...(files.length > 0 && { files }), ...(quotes.length > 0 && { quotes: quotes.map(shortQuote) }), sent };
    });
  }

  /** The same row must not stand for a later prompt too, also if all rows come again. */
  private take(prompt: SentPrompt, time: string): void {
    this.remove(prompt);
    for (const other of this.waiting) if (time > other.after) other.after = time;
  }
}

function isLate({ sent }: SentPrompt, now: number): boolean {
  return sent !== undefined && now - sent >= LATE_MS;
}
