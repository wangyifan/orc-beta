import type { ChatFile, ChatQuote, ChatRow, PromptRow } from "../web/api.ts";
import { shortQuote } from "../web/quotes.ts";

/** Before this time, a prompt that is not in the transcript is normal: Claude Code writes it about 0.3 s after the click. */
export const LATE_MS = 10_000;
/** Claude Code can begin with a prompt that waited for the end of the turn. This is enough time for its row. */
export const SETTLE_MS = 2_000;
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
  /** The time when the server had sent the prompt, in ms. Absent before that. */
  sent?: number;
}

export type SentRow = ChatRow & PromptRow & { note: string; isLate: boolean };

/** The text as it is after its way: Claude Code replaces tabs, orc cuts the ends, and both can add or remove line breaks. */
const essence = (text: string) => text.replace(/<\/?pasted_content[^>]*>|\s+/g, "").slice(0, COMPARED);

/**
 * The prompts of one session that the page has sent and that no row of the transcript has replaced yet. It decides which
 * row is which prompt. It has no DOM, so that a test can run it. After a reload it is empty, and the transcript has all.
 */
export class SentPrompts {
  private waiting: SentPrompt[] = [];
  /** The time of the last row that the page got. ISO 8601 times of the same clock, so the text tells which one is later. */
  private latest = "";
  private count = 0;

  add(text: string, files: ChatFile[] = [], quotes: ChatQuote[] = []): SentPrompt {
    // As Claude Code writes it: each tab becomes four spaces. So the box keeps its width when the row takes its place.
    const prompt = { id: -++this.count, text: text.replaceAll("\t", "    ").trim(), files, quotes, after: this.latest };
    this.waiting.push(prompt);
    return prompt;
  }

  remove(prompt: SentPrompt): void {
    this.waiting = this.waiting.filter((other) => other !== prompt);
  }

  /**
   * Takes the new rows of the chat, or all rows after a new connection, and removes each prompt that is one of them.
   * A row stands for one prompt only, so two equal prompts need two rows.
   */
  confirm(rows: ChatRow[]): void {
    const others: string[] = [];
    for (const row of rows) {
      // Mail of the user looks like a prompt, but it never came from this text field.
      if (row.kind !== "prompt" || row.from !== "user" || row.mail) continue;
      const { time = "", text, files = [], quotes = [] } = row;
      const isRow = (prompt: SentPrompt) =>
        time > prompt.after && essence(prompt.text) === essence(text) && prompt.files.length === files.length && prompt.quotes.length === quotes.length;
      const found = this.waiting.find(isRow);
      if (found) this.take(found, time);
      else others.push(time);
    }
    // A text can change on its way in a manner that nobody knows. A row too much for a moment is better than a prompt that stands there twice.
    const [prompt, ...more] = this.waiting;
    const news = others.filter((time) => prompt && time > prompt.after);
    if (prompt && more.length === 0 && news.length === 1) this.take(prompt, news[0]!);
    for (const { time = "" } of rows) if (time > this.latest) this.latest = time;
  }

  /**
   * True if the transcript will not get the prompts any more: the session is free since `freeSince`, and all of them are
   * late. One that is not late yet holds up the others, so that they come back together and in their order.
   */
  areLost(now: number, freeSince: number): boolean {
    return this.waiting.length > 0 && now - freeSince >= SETTLE_MS && this.waiting.every((prompt) => isLate(prompt, now));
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
    return this.waiting.map((prompt): SentRow => {
      const { id, text, files, quotes } = prompt;
      const late = isLate(prompt, now);
      const note = late ? "Sent, but not in the conversation yet" : "Sending";
      return { id, kind: "prompt", from: "user", text, ...(files.length > 0 && { files }), ...(quotes.length > 0 && { quotes: quotes.map(shortQuote) }), note, isLate: late };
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
