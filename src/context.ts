import { statSync } from "node:fs";
import type { ContextWindow, SessionState } from "./state.ts";
import { parseRecord, presentTranscript, readPart, readTail, type TranscriptRecord } from "./transcript.ts";

const FIRST_TAIL = 64 * 1024;
const MAX_HEAD = 1024 * 1024;
const BOUNDARY = "compact_boundary";

/** How full the context window of a session is. */
export interface ContextUse {
  /** In tokens. */
  used: number;
  /** The size of the window in tokens. Absent if orc does not know it for sure. */
  size?: number | undefined;
}

/** The context of an answer. */
interface Answer {
  model: string;
  used: number;
}

/** So that orc reads a file again only after a change. The page asks once a second. */
const known = new Map<string, { size: number; modified: number; answer: Answer | undefined }>();

/**
 * Returns how full the context window was at the last answer of the present conversation, or undefined if nobody knows:
 * before the first answer, and between a compaction and the next answer.
 */
export function readContext(env: NodeJS.ProcessEnv, state: SessionState): ContextUse | undefined {
  const path = presentTranscript(env, state);
  if (path === undefined) return undefined;
  const { size, mtimeMs: modified } = statSync(path);
  let entry = known.get(path);
  if (entry?.size !== size || entry.modified !== modified) known.set(path, (entry = { size, modified, answer: findAnswer(path, size) }));
  return entry.answer && { used: entry.answer.used, size: sizeFor(entry.answer, state.window) };
}

/** After a change of the model, the answer and the window can belong to two models. No size is better than a wrong one. */
function sizeFor({ model, used }: Answer, window: ContextWindow | undefined): number | undefined {
  return window && baseName(window.model) === baseName(model) && used <= window.size ? window.size : undefined;
}

/** The hooks write "claude-opus-4-6[1m]" for a larger window. The transcript has the name without it. */
function baseName(model: string): string {
  return model.replace(/\[[^\]]*\]$/, "");
}

function findAnswer(path: string, size: number): Answer | undefined {
  // The result of a tool after the answer can be a line of more than 1 MB.
  for (let length = FIRST_TAIL; ; length *= 8) {
    for (const line of readTail(path, length).reverse()) {
      // Only these lines are worth the parsing.
      if (!line.includes('"usage"') && !line.includes(BOUNDARY)) continue;
      const record = parseRecord(line);
      // The compaction made the context smaller. Its record has a size, but without the system prompt and the tools.
      if (record && isBoundary(record)) return undefined;
      const answer = record && answerOf(record);
      if (answer) return answer.used > 0 && !isOlderThanCompaction(path, record) ? answer : undefined;
    }
    if (length >= size) return undefined;
  }
}

/** Not the answers of a subagent, and not the messages that Claude Code writes itself, such as an error of the API. */
function answerOf({ type, isSidechain, isApiErrorMessage, message }: TranscriptRecord): Answer | undefined {
  const { model, usage } = message ?? {};
  if (type !== "assistant" || isSidechain || isApiErrorMessage || !usage || !model || model.startsWith("<")) return undefined;
  const { input_tokens: input = 0, cache_read_input_tokens: read = 0, cache_creation_input_tokens: written = 0 } = usage;
  return { model, used: input + read + written };
}

function isBoundary({ type, subtype }: TranscriptRecord): boolean {
  return type === "system" && subtype === BOUNDARY;
}

/**
 * After a move to the background or a /branch, the new file can begin with the last compaction. The messages that the
 * compaction kept then stand after it, with the size from before it.
 */
function isOlderThanCompaction(path: string, { timestamp = "" }: TranscriptRecord): boolean {
  for (const line of readPart(path, 0, MAX_HEAD).split("\n")) {
    const record = parseRecord(line);
    if (record && isBoundary(record)) return Date.parse(timestamp) < Date.parse(record.timestamp ?? "");
    if (record?.type === "user" || record?.type === "assistant") return false;
  }
  return false;
}
