import { statSync } from "node:fs";
import type { SessionState } from "./state.ts";
import { parseRecord, readBytes, sessionTranscripts } from "./transcript.ts";

/** In characters. A name is for one line of the page or of `orc ls`. */
const MAX_TITLE = 60;
/**
 * Claude Code writes this record for /rename, and again after each turn. Not used: "agent-name" and "ai-title",
 * because they also have the titles that Claude Code makes by itself.
 */
const RECORD = "custom-title";
/** Claude Code makes this name from the first prompt, for a /branch without a name. */
const BRANCH = / \(Branch(?: \d+)?\)$/;

/** What orc knows about a transcript, so that it reads only new bytes. The page needs the names once a second. */
const known = new Map<string, { offset: number; title: string | undefined }>();

/** Returns the name that the user gave to a worker with /rename. It is only for display: all commands need the id. */
export function readTitle(env: NodeJS.ProcessEnv, state: SessionState): string | undefined {
  // A lead has the name of its domain.
  if (state.role !== "worker") return undefined;
  // A new transcript can be without the name: after a /branch, or after a start without a conversation to continue.
  for (const path of sessionTranscripts(env, state)) {
    const title = titleOf(path);
    if (title !== undefined) return title;
  }
  return undefined;
}

function titleOf(path: string): string | undefined {
  const { size } = statSync(path);
  let entry = known.get(path);
  if (!entry || size < entry.offset) known.set(path, (entry = { offset: 0, title: undefined }));
  if (size > entry.offset) {
    const data = readBytes(path, entry.offset, size);
    // Claude Code can still write the last line. The next call reads it again.
    const complete = data.subarray(0, data.lastIndexOf("\n") + 1);
    entry.title = lastTitle(complete) ?? entry.title;
    entry.offset += complete.length;
  }
  return entry.title;
}

/** Looks for the record from the end, and parses only the lines that can be one. */
function lastTitle(data: Buffer): string | undefined {
  for (let end = data.length; end > 0; ) {
    const found = data.lastIndexOf(`"${RECORD}"`, end - 1);
    if (found < 0) return undefined;
    const start = data.lastIndexOf("\n", found) + 1;
    const { type, customTitle } = parseRecord(data.toString("utf8", start, data.indexOf("\n", found))) ?? {};
    const title = type === RECORD && typeof customTitle === "string" && !BRANCH.test(customTitle) ? cleanTitle(customTitle) : "";
    if (title !== "") return title;
    end = start;
  }
  return undefined;
}

/** The name goes to a terminal and to a lead. So it is one short line without characters that do not show. */
export function cleanTitle(text: string): string {
  // \p{C} has the control characters, and also those that change the direction of the text.
  const line = text.replace(/[\s\p{C}]+/gu, (part) => (/\s/.test(part) ? " " : "")).trim();
  const characters = [...line];
  return characters.length <= MAX_TITLE ? line : `${characters.slice(0, MAX_TITLE - 1).join("").trimEnd()}…`;
}
