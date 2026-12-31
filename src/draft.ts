import { createHash } from "node:crypto";
import { type Dirent, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_DOMAIN, type ConfigSource } from "./config.ts";
import { OrcError } from "./errors.ts";
import { replaceFile } from "./files.ts";

/**
 * A draft of config.yaml, domains/*.yaml and personas/*.md. It has the layout of the live files, so that the lead can
 * edit it with its file tools. The copy of the live files from its start is in the same directory. So one rename moves
 * all of a draft, and the same rename back is the way out after a rejection by mistake.
 */

/** The directories of the config, with the ending of their files. */
const DIRECTORIES: Record<string, string> = { domains: ".yaml", personas: ".md" };
/** Has one line about the change. It becomes the message in the history. */
export const MESSAGE = "message.txt";
/** It starts with a dot, as the temporary files of the tools. No such file is a part of a draft. */
const BASE = ".base.json";

/** The texts by name, such as "domains/web.yaml". */
export type Texts = Map<string, string>;

export interface Draft {
  /** Changes with each change of the files, the message or the base. */
  id: string;
  message: string;
  files: Texts;
  /** The live files at the start of the draft. */
  base: Texts;
  /** The names of the files that are different from the base, sorted. */
  changes: string[];
  /** What is in the directory, but cannot be a part of the config. */
  others: string[];
}

export function draftDirectory(home: string): string {
  return join(home, CONFIG_DOMAIN, "draft");
}

/** The last draft that somebody rejected or replaced. */
export function oldDraftDirectory(home: string): string {
  return `${draftDirectory(home)}.old`;
}

export function readLiveFiles(home: string): Texts {
  // A link is fine here: the user can keep these files somewhere else.
  return readFiles(home, (path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true).files;
}

/** Returns undefined if there is no draft. */
export function readDraft(home: string): Draft | undefined {
  const directory = draftDirectory(home);
  if (!existsSync(directory)) return undefined;
  // No links, because the text of another file would go into the config.
  const { files, others } = readFiles(directory, (_, entry) => entry.isFile());
  const message = (readOptional(join(directory, MESSAGE)) ?? "").trim();
  const base = readBase(directory);
  const changes = [...new Set([...base.keys(), ...files.keys()])].filter((name) => base.get(name) !== files.get(name)).sort();
  const id = createHash("sha256").update(JSON.stringify([message, sorted(base), sorted(files)])).digest("hex").slice(0, 16);
  return { id, message, files, base, changes, others };
}

/** Returns the live files that somebody has changed since the start of the draft, except to the same text as in the draft. */
export function findConflicts(home: string, { base, files }: Draft): string[] {
  const live = readLiveFiles(home);
  return [...new Set([...base.keys(), ...live.keys()])]
    .filter((name) => live.get(name) !== base.get(name) && live.get(name) !== files.get(name))
    .sort();
}

/** Copies the live files into a new draft. There must be no other one. */
export function createDraft(home: string): void {
  const directory = draftDirectory(home);
  const temporary = join(dirname(directory), `.draft.${process.pid}.tmp`);
  rmSync(temporary, { recursive: true, force: true });
  const live = readLiveFiles(home);
  for (const name of Object.keys(DIRECTORIES)) mkdirSync(join(temporary, name), { recursive: true });
  for (const [name, text] of live) writeFileSync(join(temporary, name), text);
  writeFileSync(join(temporary, BASE), JSON.stringify(Object.fromEntries(live)));
  renameSync(temporary, directory);
}

export function removeDraft(home: string): void {
  rmSync(draftDirectory(home), { recursive: true, force: true });
}

/** Moves the draft away, over the older one there. Returns the new place. */
export function putDraftAside(home: string): string {
  const old = oldDraftDirectory(home);
  rmSync(old, { recursive: true, force: true });
  renameSync(draftDirectory(home), old);
  return old;
}

/**
 * Makes the draft live. Each file changes in one step. The order keeps a config that loads at each moment, also if orc is
 * killed in between: a domain file loads without the others, and at least one of them is always there. After an error,
 * the old files come back.
 */
export function writeLiveFiles(home: string, { files, changes }: Draft): void {
  const live = readLiveFiles(home);
  const isDomain = (name: string) => !name.startsWith("personas/");
  const changed = changes.filter((name) => files.has(name)).sort((a, b) => Number(isDomain(a)) - Number(isDomain(b)));
  const removed = changes.filter((name) => !files.has(name)).sort((a, b) => Number(isDomain(b)) - Number(isDomain(a)));
  const done: string[] = [];
  try {
    for (const name of [...changed, ...removed]) {
      done.push(name);
      writeLiveFile(join(home, name), files.get(name));
    }
  } catch (error) {
    const kept: string[] = [];
    for (const name of done.reverse()) {
      try {
        if (readLiveFiles(home).get(name) === live.get(name)) continue;
        writeLiveFile(join(home, name), live.get(name));
      } catch {
        kept.push(name);
      }
    }
    const state = kept.length === 0 ? "the live files are as before" : `check these live files: ${kept.join(", ")}`;
    throw new OrcError(`cannot write the config: ${(error as Error).message} (${state})`);
  }
}

function writeLiveFile(path: string, text: string | undefined): void {
  if (text === undefined) return rmSync(path, { force: true });
  const stat = statSync(path, { throwIfNoEntry: false });
  // Not the link itself, and the user can have closed the file for others.
  if (stat) replaceFile(realpathSync(path), text, stat.mode & 0o777);
  else replaceFile(path, text);
}

/** For the loader of the config. */
export function sourceOf(files: Texts): ConfigSource {
  return {
    read: (file) => {
      const text = files.get(file);
      if (text === undefined) throw new Error("not found");
      return text;
    },
    listDomains: () => namesIn(files, "domains"),
    label: (file) => file,
  };
}

/** Returns the names of the files in a directory of the config. */
export function namesIn(files: Texts, directory: string): string[] {
  return [...files.keys()].filter((file) => dirname(file) === directory).map((file) => file.slice(directory.length + 1));
}

function readFiles(root: string, isUsable: (path: string, entry: Dirent) => boolean): { files: Texts; others: string[] } {
  const files: Texts = new Map();
  const others: string[] = [];
  const look = (directory: string, isConfig: (name: string) => boolean) => {
    for (const entry of listDirectory(join(root, directory))) {
      const name = join(directory, entry.name);
      if (entry.name.startsWith(".") || name === MESSAGE || (directory === "" && Object.hasOwn(DIRECTORIES, name))) continue;
      const path = join(root, name);
      if (isConfig(entry.name) && isUsable(path, entry)) files.set(name, readText(path));
      else others.push(name);
    }
  };
  look("", (name) => name === "config.yaml");
  for (const [directory, ending] of Object.entries(DIRECTORIES)) look(directory, (name) => name.endsWith(ending));
  return { files, others };
}

function listDirectory(path: string): Dirent[] {
  try {
    return readdirSync(path, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new OrcError(`cannot read ${path}: ${(error as Error).message}`);
  }
}

function readBase(directory: string): Texts {
  try {
    const base: unknown = JSON.parse(readText(join(directory, BASE)));
    const entries = Object.entries(base as Record<string, unknown>);
    if (entries.every((entry): entry is [string, string] => typeof entry[1] === "string")) return new Map(entries);
  } catch {
    // The error below is for all cases.
  }
  throw new OrcError(`the draft in ${directory} has no usable copy of the live files (start again with "orc config draft --new")`);
}

function readOptional(path: string): string | undefined {
  return existsSync(path) ? readText(path) : undefined;
}

function readText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    throw new OrcError(`cannot read ${path}: ${(error as Error).message}`);
  }
}

function sorted(texts: Texts): [string, string][] {
  return [...texts].sort(([a], [b]) => (a < b ? -1 : 1));
}
