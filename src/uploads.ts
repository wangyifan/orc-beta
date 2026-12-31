import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NAME } from "./config.ts";
import { OrcError } from "./errors.ts";
import type { Session } from "./sessions.ts";
import { filesDirectory, LEAD, picturesDirectory } from "./state.ts";
import type { ChatFile } from "./web/api.ts";
import { isImageName, missingEnding, refusalOf, typeOf } from "./web/filetype.ts";

/** Claude Code deletes a transcript after the same time. */
const KEEP_MS = 30 * 24 * 3600 * 1000;
/** With the random start and the longest ending, a name stays below the 255 bytes of Linux. */
const MAX_STEM = 40;
/** The name of a file in the directory of a session: a random start, then a safe form of the name that the user knows. */
const STORED = /^[0-9a-f]{8}-([\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*)$/u;
/**
 * Stands above the paths, also in a prompt without a text. Claude Code turns a paste that is only the path of an
 * image into an attachment, and then the transcript has no path.
 */
const HEADING = "Files for this prompt:";

/** Saves a file that the user adds to a prompt. Returns its name in the directory of the session. */
export function saveUpload(home: string, { domain, name: session, state }: Pick<Session, "domain" | "name" | "state">, name: string, content: Uint8Array): string {
  // A message for a lead that does not run waits for its next start, and so do its files.
  if (!state && session !== LEAD) throw new OrcError(`${domain}/${session} has no state file, so orc did not create it`);
  const refusal = refusalOf(name, content);
  if (refusal !== undefined) throw new OrcError(refusal);
  const directory = filesDirectory(home, domain, session);
  const file = `${randomBytes(4).toString("hex")}-${safeName(name)}`;
  const stored = file + missingEnding(file, typeOf(content));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // "wx" never writes over another file.
  writeFileSync(join(directory, stored), content, { flag: "wx", mode: 0o600 });
  return stored;
}

/** Keeps letters of all languages, digits and the ending. A "/" or a dot at the start could lead to another place. */
export function safeName(name: string): string {
  const plain = name.normalize("NFC").replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-").replace(/^[^\p{L}\p{N}]+/u, "");
  const [, stem = "", ending = ""] = /^(.*?)(\.[a-z0-9]{1,10})?$/i.exec(plain) ?? [];
  return ([...stem].slice(0, MAX_STEM).join("") || "file") + ending;
}

/** Returns the path of a file of a session, or of a picture in its answers, or undefined. All three names can come from a request. */
export function findUpload(home: string, domain: string, session: string, file: string): string | undefined {
  if (!NAME.test(domain) || !NAME.test(session) || !STORED.test(file)) return undefined;
  const paths = [filesDirectory, picturesDirectory].map((directoryOf) => join(directoryOf(home, domain, session), file));
  // Not a link, because it could lead to another place.
  return paths.find((path) => lstatSync(path, { throwIfNoEntry: false })?.isFile());
}

/** The address of a file for the page. */
export function fileUrl(domain: string, session: string, file: string): string {
  return `/files/${domain}/${session}/${encodeURIComponent(file)}`;
}

/** Tells whose files are in a directory from `filesDirectory`. */
export function ownerOf(directory: string): { home: string; domain: string; session: string } {
  const [domain = "", , session = ""] = directory.split("/").slice(-3);
  return { home: join(directory, "../../.."), domain, session };
}

/** Returns the name without the random start. */
export function shownName(file: string): string {
  return STORED.exec(file)?.[1] ?? file;
}

/** Adds the paths of files to the text of a prompt. */
export function addFiles(home: string, { domain, name }: Pick<Session, "domain" | "name">, text: string, files: string[]): string {
  if (files.length === 0) return text;
  const paths = files.map((file) => {
    const path = findUpload(home, domain, name, file);
    if (path === undefined) throw new OrcError(`${domain}/${name} has no file "${file}". Add it again.`);
    return `- ${path}`;
  });
  return [...(text.trim() === "" ? [] : [text, ""]), HEADING, ...paths].join("\n");
}

/** The opposite of `addFiles`, for the chat. `directory` is the one of the session. */
export function splitFiles(prompt: string, directory: string): { text: string; files: ChatFile[] } {
  const start = prompt.lastIndexOf(HEADING);
  const lines = prompt.slice(start + HEADING.length).trim().split("\n");
  const names = lines.map((line) => (line.startsWith(`- ${directory}/`) ? line.slice(directory.length + 3) : ""));
  if (start < 0 || !names.every((name) => STORED.test(name))) return { text: prompt, files: [] };
  const { domain, session } = ownerOf(directory);
  const files = names.map((file) => ({
    name: shownName(file),
    url: fileUrl(domain, session, file),
    isImage: isImageName(file),
  }));
  return { text: prompt.slice(0, start).trim(), files };
}

/** Removes the old files and pictures of a lead. A lead has no end, but the files of a worker go away with `orc rm`. */
export function removeOldUploads(home: string, domain: string, now = Date.now()): number {
  return removeOld(filesDirectory(home, domain, LEAD), now) + removeOld(picturesDirectory(home, domain, LEAD), now);
}

function removeOld(directory: string, now: number): number {
  let files: string[];
  try {
    files = readdirSync(directory).filter((file) => STORED.test(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  const old = files.map((file) => join(directory, file)).filter((path) => now - lstatSync(path).mtimeMs > KEEP_MS);
  for (const path of old) rmSync(path);
  return old.length;
}
