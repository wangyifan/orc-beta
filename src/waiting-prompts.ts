import type { Block, TranscriptRecord } from "./transcript.ts";

/** A prompt that somebody sent during a turn. Claude Code keeps it until Claude can read it. */
export interface WaitingPrompt {
  /** The number of its record among those that say that a prompt waits. */
  id: number;
  /** ISO 8601 */
  time: string;
  /** Exactly as it will stand in the conversation. Absent during a compaction: Claude Code does not write it then. */
  text?: string | undefined;
  /** The time in ms when Claude Code took it out of its queue. Its row in the conversation comes up to some ms later. */
  taken?: number;
}

/** After this time, no row comes any more for a prompt that Claude Code took out of its queue, for example for a command. */
const TAKEN_MS = 10_000;
/** An older stop belongs to an earlier turn. */
const STOP_MS = 3_000;

/**
 * Follows the queue of Claude Code in the records of a transcript (2.1.358, type "queue-operation"):
 *
 * - "enqueue": something waits. It has the text, but not during a compaction.
 * - "dequeue": the turn is over, and Claude Code takes the oldest one. It has no text. The row of the prompt comes next,
 *   but the last words of an answer that the user stopped can come between them.
 * - "remove" with the text: Claude reads it in the middle of the turn. An attachment "queued_command" comes next.
 * - "popAll" with the text: the user took it back into the input box with the arrow up.
 *
 * Claude Code also writes prompts itself, for example after a usage limit, for a schedule or for /loop. They go through the
 * queue also when the session is free. Their row has "isMeta" and the source "system", but their "enqueue" looks like one
 * of the user. So during a turn, one of them waits like a message of the user.
 *
 * The queue is only in the memory of Claude Code. If its process ends, no record says that the prompts are gone.
 */
export class WaitingPrompts {
  private prompts: WaitingPrompt[] = [];
  private count = 0;

  /** All that waits, the oldest first: also commands, and messages of Claude Code itself. */
  list(now = Date.now()): WaitingPrompt[] {
    return this.prompts.filter(({ taken }) => taken === undefined || now - taken < TAKEN_MS);
  }

  add(record: TranscriptRecord): void {
    const { type, operation, timestamp: time = "", attachment, message } = record;
    if (type === "queue-operation") {
      const text = typeof record.content === "string" ? record.content : undefined;
      const sameText = (prompt: WaitingPrompt) => prompt.taken === undefined && prompt.text === text;
      const take = (prompt = this.prompts.find(({ taken }) => taken === undefined)) => prompt && (prompt.taken = Date.parse(time));
      if (operation === "enqueue") this.prompts.push({ id: ++this.count, time, text });
      else if (operation === "dequeue") take();
      else if (operation === "remove") take(this.prompts.find(sameText));
      else if (operation === "popAll") this.drop(this.prompts.find(sameText));
    } else if (type === "attachment" && attachment?.type === "queued_command") {
      this.arrive(textOf(attachment.prompt));
    } else if (type === "user" && (!record.isMeta || record.promptSource === "system")) {
      this.arrive(textOf(message?.content));
    } else if (type === "assistant") {
      // Claude answers, so what Claude Code took before that had no row. One with a row is not in the list any more.
      this.prompts = this.prompts.filter(({ taken }) => taken === undefined || Date.parse(time) < taken);
    }
  }

  /**
   * Removes and returns the prompts that Claude will never read. `starts` has the times when Claude Code started: a prompt
   * from before the last one is gone. Without such a time, a prompt that did not wait says the same: nothing can wait
   * before it. `record` is the next one of the transcript, or undefined at its end.
   */
  takeLost(starts: string[], record?: TranscriptRecord): WaitingPrompt[] {
    const until = record ? record.timestamp : "9";
    if (this.prompts.length === 0 || until === undefined) return [];
    const isLost = ({ time, taken }: WaitingPrompt) =>
      taken === undefined && ((record?.promptSource === "typed" && time < until) || starts.some((start) => time < start && start <= until));
    const lost = this.prompts.filter(isLost);
    if (lost.length > 0) this.prompts = this.prompts.filter((prompt) => !lost.includes(prompt));
    return lost;
  }

  /** The conversation has a prompt with this text now. */
  private arrive(text: string): void {
    const same = this.prompts.filter((prompt) => prompt.text === text);
    // One without a text can be any of them, but only after Claude Code took it.
    this.drop(same.find(({ taken }) => taken !== undefined) ?? same[0] ?? this.prompts.find((prompt) => prompt.text === undefined && prompt.taken !== undefined));
  }

  private drop(prompt: WaitingPrompt | undefined): void {
    this.prompts = this.prompts.filter((other) => other !== prompt);
  }
}

/** Without the images: the queue has only the text. */
function textOf(content: string | Block[] | undefined): string {
  return typeof content === "string" ? content : (content ?? []).flatMap(({ type, text }) => (type === "text" && text !== undefined ? [text] : [])).join("\n");
}

/** True if a prompt begins a turn without a hook: one that waited. A command begins none, and a message of Claude Code itself runs the hook. */
const beginsTurn = ({ text = "" }: WaitingPrompt) => !/^(\/|<task-notification>)/.test(text);

/**
 * True if the next turn begins at once, with a prompt that waited for the end of this one. `records` are those of the turn
 * that just ended. `byUser` is true after a stop of the user: then they can go on with the start of the next turn. Otherwise
 * the last row says nothing, because the answer can be missing while the hook of the end runs.
 */
export function startsNextTurn(records: TranscriptRecord[], starts: string[], byUser: boolean, now = Date.now()): boolean {
  const waiting = new WaitingPrompts();
  let [isStopped, isNext] = [false, false];
  for (const record of records) {
    waiting.takeLost(starts, record);
    waiting.add(record);
    const { type, timestamp = "", message, promptSource } = record;
    if ((type !== "user" && type !== "assistant") || record.isMeta || record.isSidechain) continue;
    // Several prompts can begin it together.
    isNext = (isStopped || isNext) && promptSource === "queued";
    isStopped = textOf(message?.content).startsWith("[Request interrupted") && now - Date.parse(timestamp) < STOP_MS;
  }
  waiting.takeLost(starts);
  return (byUser && isNext) || waiting.list().some(beginsTurn);
}
