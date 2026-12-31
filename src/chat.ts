import { closeSync, openSync, readSync, statSync } from "node:fs";
import { TAGS } from "./control.ts";
import { readUserMessages } from "./mailbox.ts";
import { showPictures } from "./pictures.ts";
import type { SessionState } from "./state.ts";
import { firstQuestion, planTitle, toolName } from "./tools.ts";
import { type Block, parseRecord, sessionTranscript, type TranscriptRecord } from "./transcript.ts";
import { ownerOf, splitFiles } from "./uploads.ts";
import type { AnswerRow, ChatRow, ChatUpdate, EventRow, PromptRow, ToolRow } from "./web/api.ts";
import { shortQuote, splitQuotes } from "./web/quotes.ts";

/** The page shows this much of a text. The transcript has all of it. */
const MAX_TEXT = 20_000;
const MAX_SUMMARY = 200;
/** The most useful field of a tool input, for the line that is always visible. */
const SUMMARY_FIELDS = ["command", "file_path", "path", "pattern", "url", "query", "skill", "description", "prompt"];

/** Turns a transcript into the rows of a chat. It reads only what is new since the last call. */
export class ChatReader {
  /** Null before the first call, so that the page also hears of a session without a transcript. */
  private path: string | undefined | null = null;
  private offset = 0;
  /** The start of a line that Claude Code still writes. */
  private rest = Buffer.alloc(0);
  private rows: ChatRow[] = [];
  private tools = new Map<string, ChatRow & ToolRow>();
  private changed = new Set<ChatRow>();
  private readonly limit: number;

  /** The first update has at most `limit` rows. */
  constructor(limit: number) {
    this.limit = limit;
  }

  /** Returns undefined if nothing changed since the last call. `files` is the directory for the files of the session. */
  read(env: NodeJS.ProcessEnv, state: SessionState, files: string): ChatUpdate | undefined {
    const path = sessionTranscript(env, state);
    const size = path === undefined ? 0 : statSync(path).size;
    const reset = path !== this.path || size < this.offset;
    if (reset) {
      [this.path, this.offset, this.rest] = [path, 0, Buffer.alloc(0)];
      [this.rows, this.tools] = [[], new Map()];
    }
    this.changed.clear();
    if (path !== undefined && size > this.offset) this.readFile(path, size, state.directory, files);
    if (reset) {
      const rows = this.rows.slice(-this.limit);
      return { reset, earlier: this.rows.length - rows.length, rows };
    }
    return this.changed.size > 0 ? { reset, earlier: 0, rows: [...this.changed] } : undefined;
  }

  private readFile(path: string, size: number, directory: string, files: string): void {
    const buffer = Buffer.alloc(size - this.offset);
    const file = openSync(path, "r");
    let length: number;
    try {
      length = readSync(file, buffer, 0, buffer.length, this.offset);
    } finally {
      closeSync(file);
    }
    this.offset += length;
    const data = Buffer.concat([this.rest, buffer.subarray(0, length)]);
    const end = data.lastIndexOf("\n") + 1;
    this.rest = data.subarray(end);
    for (const line of data.subarray(0, end).toString("utf8").split("\n")) {
      const record = parseRecord(line);
      if (record && !record.isMeta && !record.isSidechain) this.addRecord(record, directory, files);
    }
  }

  private addRecord(record: TranscriptRecord, directory: string, files: string): void {
    const { type, timestamp: time, message, attachment } = record;
    const add = (row: PromptRow | AnswerRow | ToolRow | EventRow) => {
      const added: ChatRow = { id: this.rows.length, time, ...row };
      this.rows.push(added);
      this.changed.add(added);
      return added;
    };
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
    this.changed.add(row);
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
