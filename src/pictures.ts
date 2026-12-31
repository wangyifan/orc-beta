import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lexer, type Tokens, walkTokens } from "marked";
import { replaceFile } from "./files.ts";
import { sizeOf } from "./imagesize.ts";
import { picturesDirectory, readStates } from "./state.ts";
import { parseRecord, readBytes, sessionTranscript, type TranscriptRecord } from "./transcript.ts";
import { fileUrl, safeName } from "./uploads.ts";
import type { Picture } from "./web/api.ts";
import { isImage, typeOf } from "./web/filetype.ts";

const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
/** In one answer. */
const MAX_PICTURES = 10;
/** The size of a picture is in this part. A JPEG can have a profile of the camera before it. */
const HEAD_BYTES = 256 * 1024;
/** After a restart, the daemon looks at this much of a transcript again. */
const FIRST_BYTES = 1024 * 1024;

/**
 * Returns the pictures that a text of an agent shows, by their address in the Markdown, or undefined if there are none.
 * orc keeps a copy of each one, because a screenshot is often in /tmp, and the next one often has the same name.
 * The daemon does this about a second after the answer. The chat does it too, for example if the daemon did not run.
 */
export function showPictures(home: string, domain: string, session: string, record: TranscriptRecord, text: string): Record<string, Picture> | undefined {
  const sources = text.includes("![") ? findSources(text) : new Map<string, string>();
  if (sources.size === 0) return undefined;
  const directory = picturesDirectory(home, domain, session);
  // A copy of the conversation, for example after /branch, has the same id. An answer with a tool call has several records.
  const id = record.message?.id ?? record.timestamp ?? "";
  const pictures = [...sources].map(([source, path], i): [string, Picture] => {
    if (i >= MAX_PICTURES) return [source, { problem: `an answer shows at most ${MAX_PICTURES} pictures` }];
    const name = `${createHash("sha256").update(`${id}\0${path}`).digest("hex").slice(0, 8)}-${safeName(basename(path))}`;
    try {
      const copy = join(directory, name);
      if (!lstatSync(copy, { throwIfNoEntry: false })?.isFile()) {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        replaceFile(copy, readPicture(path, Date.parse(record.timestamp ?? "")), 0o600);
      }
      return [source, { url: fileUrl(domain, session, name), ...readSize(copy) }];
    } catch (error) {
      return [source, { problem: problemOf(error as Error) }];
    }
  });
  return Object.fromEntries(pictures);
}

/** Returns the paths of the local pictures in a text, by their address. An address on the web is not one of them. */
function findSources(text: string): Map<string, string> {
  const sources = new Map<string, string>();
  // The page uses the same parser, so both find the same pictures.
  walkTokens(lexer(text, { gfm: true }), (token) => {
    const path = token.type === "image" ? pathOf((token as Tokens.Image).href) : undefined;
    if (path !== undefined) sources.set((token as Tokens.Image).href, path);
  });
  return sources;
}

function pathOf(address: string): string | undefined {
  if (address.startsWith("/")) return address;
  if (address.startsWith("~/")) return join(homedir(), address.slice(2));
  if (!address.startsWith("file:")) return undefined;
  try {
    return fileURLToPath(address);
  } catch {
    // For example with the name of another computer.
    return undefined;
  }
}

/** A reason for the user why there is no picture. */
class Problem extends Error {}

/**
 * Reads the file of a picture. `shown` is the time of the answer in ms. If the file has changed since then, it is not the
 * picture that the agent has shown. The time of the last change of the inode counts, because `mv` and `cp -p` keep the other one.
 */
function readPicture(path: string, shown: number): Buffer {
  const file = openFile(path);
  try {
    const stat = fstatSync(file);
    if (!stat.isFile()) throw new Problem("this is not a file");
    if (stat.size > MAX_PICTURE_BYTES) throw new Problem(`larger than ${MAX_PICTURE_BYTES / 1024 / 1024} MB`);
    if (Math.floor(stat.ctimeMs) > shown) throw new Problem("the file has changed since this answer");
    const content = readFileSync(file);
    // The same check as for the copy, so that a file without a picture never gets one.
    sizeOfPicture(content.subarray(0, HEAD_BYTES));
    return content;
  } finally {
    closeSync(file);
  }
}

function openFile(path: string): number {
  try {
    // Not a link, as for the files of a prompt. Without O_NONBLOCK, a pipe would stop orc.
    return openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") throw new Problem("the file does not exist");
    if (code === "ELOOP") throw new Problem("this is a link");
    throw error;
  }
}

function readSize(copy: string): { width: number; height: number } {
  return sizeOfPicture(readBytes(copy, 0, Math.min(statSync(copy).size, HEAD_BYTES)));
}

function sizeOfPicture(start: Buffer): { width: number; height: number } {
  // The content decides, not the name.
  const type = typeOf(start);
  if (type === undefined || !isImage(type)) throw new Problem("not a PNG, JPEG, GIF or WebP image");
  const size = sizeOf(type, start);
  if (!size) throw new Problem("the image is damaged");
  return size;
}

function problemOf(error: Error): string {
  if (error instanceof Problem) return error.message;
  const { code } = error as NodeJS.ErrnoException;
  return `orc cannot copy the file${code === undefined ? "" : `: ${code}`}`;
}

/** How far the daemon has read each transcript. */
const offsets = new Map<string, number>();

/** Copies the pictures in the new answers of a domain, also if no page is open. */
export function keepPictures(home: string, domain: string, env: NodeJS.ProcessEnv): void {
  for (const [session, state] of readStates(home, domain)) {
    const path = state.status === "queued" ? undefined : sessionTranscript(env, state);
    if (path === undefined) continue;
    const { size } = statSync(path);
    const known = offsets.get(path);
    const offset = known === undefined || size < known ? Math.max(0, size - FIRST_BYTES) : known;
    if (size === offset) continue;
    const data = readBytes(path, offset, size);
    // Claude Code can still write the last line. The next call reads it again.
    const complete = data.subarray(0, data.lastIndexOf("\n") + 1);
    offsets.set(path, offset + complete.length);
    if (!complete.includes("![")) continue;
    for (const line of complete.toString("utf8").split("\n")) {
      const record = line.includes("![") ? parseRecord(line) : undefined;
      for (const text of record ? answersOf(record) : []) showPictures(home, domain, session, record!, text);
    }
  }
}

function answersOf({ type, isMeta, isSidechain, message }: TranscriptRecord): string[] {
  if (type !== "assistant" || isMeta || isSidechain) return [];
  const { content = [] } = message ?? {};
  return typeof content === "string" ? [content] : content.flatMap(({ type, text }) => (type === "text" && text ? [text] : []));
}
