import { statSync } from "node:fs";
import { basename } from "node:path";
import { TAGS } from "./control.ts";
import { readUserMessages } from "./mailbox.ts";
import { showPictures } from "./pictures.ts";
import { sessionFiles, type SessionState } from "./state.ts";
import { firstQuestion, planTitle, toolName } from "./tools.ts";
import { type Block, parseRecord, readBytes, readInto, sessionTranscript, startTimes, type TranscriptRecord } from "./transcript.ts";
import { ownerOf, splitFiles } from "./uploads.ts";
import { type WaitingPrompt, WaitingPrompts } from "./waiting-prompts.ts";
import type { AnswerRow, ChatRow, ChatUpdate, EventRow, PromptRow, QueuedView, ToolRow } from "./web/api.ts";
import { shortQuote, splitQuotes } from "./web/quotes.ts";

/** The page shows this much of a text. The transcript has all of it. */
const MAX_TEXT = 20_000;
const MAX_SUMMARY = 200;
/** The most useful field of a tool input, for the line that is always visible. */
const SUMMARY_FIELDS = ["command", "file_path", "path", "pattern", "url", "query", "skill", "description", "prompt"];

/** The server reads this much of a transcript at a time, so that other pages do not wait. It takes about 12 ms. */
const PART_BYTES = 4 * 1024 * 1024;
/** So many bytes tell if a file still begins with what the server has read. */
const END_BYTES = 64;
/** All conversations use the same one. New ones for each part would make the process 100 MB larger. */
let buffer = Buffer.alloc(0);

/**
 * Turns the transcript of a session into the rows of a chat. It reads only what is new since the last call, and keeps only
 * the rows: the process must stay small, because the time for the start of each tmux command grows with it. Several pages can share one.
 */
export class Conversation {
  /** Null before the first call, so that the page also hears of a session without a transcript. */
  private path: string | undefined | null = null;
  private offset = 0;
  /** The last bytes before the offset. */
  private end = Buffer.alloc(0);
  /** The start of a line that Claude Code still writes, or that goes on in the next part. */
  private rest = Buffer.alloc(0);
  private rows: ChatRow[] = [];
  /** The number of the last change of each row. */
  private changes: number[] = [];
  /** Counts the changes. It never goes back, also not with a new transcript. */
  private count = 0;
  /** The number of the change that began the present transcript. */
  private start = 0;
  private tools = new Map<string, ChatRow & ToolRow>();
  private waiting = new WaitingPrompts();
  /** The times when Claude Code started with this conversation. */
  private starts: string[] = [];
  /** The length of all texts in the rows. */
  size = 0;

  /** Reads the next part of the transcript. Returns true at its end. `files` is the directory for the files of the session. */
  readPart(env: NodeJS.ProcessEnv, state: SessionState, files: string): boolean {
    const path = sessionTranscript(env, state);
    const size = path === undefined ? 0 : statSync(path).size;
    if (path !== this.path || size < this.offset || (path !== undefined && size > this.offset && !this.goesOn(path))) this.restart(path);
    if (path === undefined) return true;
    const { home, domain, session } = ownerOf(files);
    this.starts = startTimes(sessionFiles(home, domain, session).starts, basename(path, ".jsonl"));
    if (size > this.offset) this.readFile(path, size, state.directory, files);
    if (this.offset < size) return false;
    this.addLost(files);
    return true;
  }

  /** The rows that are new or different since a change. `isNew` is true if they are from another transcript. */
  since(change: number): { isNew: boolean; rows: ChatRow[]; change: number } {
    const isNew = change < this.start;
    return { isNew, rows: isNew ? this.rows : this.rows.filter((_, i) => this.changes[i]! > change), change: this.count };
  }

  /** The prompts that wait in the queue of Claude Code. */
  queued(files: string): QueuedView[] {
    return this.waiting.list().flatMap((prompt) => queuedView(prompt, files));
  }

  /** False if somebody has written the file again from its start. */
  private goesOn(path: string): boolean {
    return readBytes(path, this.offset - this.end.length, this.offset).equals(this.end);
  }

  private restart(path: string | undefined): void {
    [this.path, this.offset, this.end, this.rest] = [path, 0, Buffer.alloc(0), Buffer.alloc(0)];
    [this.rows, this.changes, this.size, this.tools, this.waiting] = [[], [], 0, new Map(), new WaitingPrompts()];
    this.start = ++this.count;
  }

  private readFile(path: string, size: number, directory: string, files: string): void {
    const { length: known } = this.rest;
    const wanted = Math.min(size - this.offset, PART_BYTES);
    if (buffer.length < known + wanted) buffer = Buffer.allocUnsafeSlow(known + wanted);
    this.rest.copy(buffer);
    const length = readInto(buffer.subarray(known, known + wanted), path, this.offset);
    this.offset += length;
    const data = buffer.subarray(0, known + length);
    this.end = Buffer.from(data.subarray(-END_BYTES));
    let start = 0;
    for (let end = data.indexOf("\n"); end >= 0; end = data.indexOf("\n", start)) {
      const record = parseRecord(data.toString("utf8", start, end));
      start = end + 1;
      if (!record || record.isSidechain) continue;
      this.addLost(files, record);
      this.waiting.add(record);
      if (!record.isMeta) this.addRecord(record, directory, files);
    }
    this.rest = Buffer.from(data.subarray(start));
  }

  /** A prompt that Claude will never read stays in the conversation, before the next record, and says so. */
  private addLost(files: string, next?: TranscriptRecord): void {
    for (const prompt of this.waiting.takeLost(this.starts, next)) {
      const { time, prompt: row } = queuedView(prompt, files)[0] ?? {};
      if (row) this.addRow(time, { ...row, isUnread: true });
    }
  }

  private addRow(time: string | undefined, row: PromptRow | AnswerRow | ToolRow | EventRow): ChatRow {
    const added: ChatRow = { id: this.rows.length, time, ...row };
    this.rows.push(added);
    this.changes.push(++this.count);
    for (const value of Object.values(row)) if (typeof value === "string") this.size += value.length;
    return added;
  }

  private addRecord(record: TranscriptRecord, directory: string, files: string): void {
    const { type, timestamp: time, message, attachment } = record;
    const add = (row: PromptRow | AnswerRow | ToolRow | EventRow) => this.addRow(time, row);
    const blocks = toBlocks(message?.content);
    if (type === "assistant") {
      for (const block of blocks) {
        if (block.type === "text" && block.text?.trim()) {
          if (record.isApiErrorMessage) add({ kind: "event", text: cut(block.text), failed: true });
          else {
            const { home, domain, session } = ownerOf(files);
            const pictures = showPictures(home, domain, session, record, block.text);
            add({ kind: "answer", text: cut(block.text), ...(pictures && { pictures }) });
          }
        } else if (block.type === "tool_use") {
          const { name = "Tool", input = {}, id = "" } = block;
          const row = add({ kind: "tool", name: toolName(name), summary: summarize(input, directory), input: formatInput(input) });
          if (row.kind === "tool") this.tools.set(id, row);
        }
      }
    } else if (type === "user") {
      for (const block of blocks) if (block.type === "tool_result") this.addResult(block);
      const text = textOf(blocks.filter((block) => block.type !== "tool_result"));
      if (record.isCompactSummary) add({ kind: "event", text: "Claude Code compacted the conversation", detail: cut(text) });
      else promptRows(text, files).forEach(add);
    } else if (type === "attachment" && attachment?.type === "queued_command") {
      // A prompt that came in the middle of a turn.
      promptRows(textOf(toBlocks(attachment.prompt)), files).forEach(add);
    }
  }

  private addResult({ tool_use_id: id = "", content, is_error: failed }: Block): void {
    const row = this.tools.get(id);
    if (!row) return;
    row.result = cut(textOf(toBlocks(content)));
    if (failed) row.failed = true;
    this.changes[row.id] = ++this.count;
    this.size += row.result.length;
  }
}

/** What one page has of a conversation. */
export class ChatReader {
  readonly conversation: Conversation;
  private readonly limit: number;
  /** The last change that the page has. */
  private change = 0;
  /** The last prompts that wait, as JSON. */
  private queued = "";

  /** The first update has at most `limit` rows. */
  constructor(limit: number, conversation = new Conversation()) {
    this.limit = limit;
    this.conversation = conversation;
  }

  /** Reads the whole transcript and returns what is new for the page. */
  read(env: NodeJS.ProcessEnv, state: SessionState, files: string): ChatUpdate | undefined {
    while (!this.conversation.readPart(env, state, files));
    return this.update(files);
  }

  /** Returns undefined if nothing changed since the last call. Only for a conversation that has been read to its end. */
  update(files: string): ChatUpdate | undefined {
    const { isNew: reset, rows, change } = this.conversation.since(this.change);
    const queued = this.conversation.queued(files);
    const isSame = JSON.stringify(queued) === this.queued;
    [this.change, this.queued] = [change, JSON.stringify(queued)];
    if (reset) {
      const last = rows.slice(-this.limit);
      return { reset, earlier: rows.length - last.length, rows: last, queued };
    }
    return rows.length > 0 || !isSame ? { reset, earlier: 0, rows, queued } : undefined;
  }
}

/** Usually one row, but each message of the user in a delivery of mail has its own. `directory` has the files of the session. */
function promptRows(prompt: string, directory: string): (PromptRow | EventRow)[] {
  const text = prompt.replace(/<\/?pasted_content[^>]*>\n?/g, "").trim();
  if (text === "") return [];
  if (text.startsWith("[Request interrupted")) return [{ kind: "event", text: "Interrupted" }];
  // Claude Code writes its own messages and the commands of the user as XML.
  const tag = (name: string) => new RegExp(`<${name}>(.*?)</${name}>`, "s").exec(text)?.[1]?.trim();
  if (text.startsWith("<command-")) return [{ kind: "event", text: `${tag("command-name") ?? "Command"} ${tag("command-args") ?? ""}`.trim() }];
  if (text.startsWith("<task-notification>")) return [{ kind: "event", text: tag("summary") ?? "A background task has ended" }];
  if (/^<(local-command-|bash-|system-reminder)/.test(text)) return [];
  const mail = readUserMessages(text);
  if (mail) return mail.map(({ body, ...mail }) => ({ ...ownRow("user", body, directory, mail.chat), mail }));
  const from = (["user", "lead", "orc"] as const).find((from) => text.startsWith(TAGS[from]));
  return [ownRow(from ?? "user", from ? text.slice(TAGS[from].length).trim() : text, directory)];
}

/** Empty for what is no prompt of the user or the lead: a command, or a message of orc or of Claude Code itself. */
function queuedView({ id, time, text }: WaitingPrompt, directory: string): QueuedView[] {
  if (text === undefined) return [{ id, time }];
  if (/^(\/|<agent-message\b)/.test(text)) return [];
  const [row, ...more] = promptRows(text, directory);
  // orc delivers mail only to a session that is free, so it does not wait here.
  return row?.kind === "prompt" && row.from !== "orc" && !row.mail && more.length === 0 ? [{ id, time, prompt: row }] : [];
}

/** `chat` is the session that the quotes come from, if it is another one. */
function ownRow(from: PromptRow["from"], text: string, directory: string, chat?: string): PromptRow {
  // First the quotes, because a quote can have a list of files in it.
  const { quotes, text: own } = splitQuotes(text, chat);
  const { text: rest, files } = splitFiles(own, directory);
  return { kind: "prompt", from, text: cut(rest), ...(files.length > 0 && { files }), ...(quotes.length > 0 && { quotes: quotes.map(shortQuote) }) };
}

function toBlocks(content: string | Block[] | undefined): Block[] {
  return typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []);
}

function textOf(blocks: Block[]): string {
  return blocks.map(({ type, text }) => text ?? `[${type}]`).join("\n");
}

function summarize(input: Record<string, unknown>, directory: string): string {
  const text = SUMMARY_FIELDS.map((field) => input[field]).find((value) => typeof value === "string") ?? planTitle(input.plan) ?? firstQuestion(input) ?? "";
  const line = text.replaceAll(`${directory}/`, "").trim().split("\n")[0] ?? "";
  return line.length <= MAX_SUMMARY ? line : `${line.slice(0, MAX_SUMMARY)}…`;
}

function formatInput(input: Record<string, unknown>): string {
  const lines = Object.entries(input).map(([name, value]) => {
    const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
    return text.includes("\n") ? `${name}:\n${text}` : `${name}: ${text}`;
  });
  return cut(lines.join("\n"));
}

function cut(text: string): string {
  return text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT)}\n… (${text.length - MAX_TEXT} more characters are in the transcript)`;
}
