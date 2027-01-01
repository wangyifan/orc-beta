import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BuildState } from "./api.ts";
import { listScripts, pageFiles } from "./assets.ts";

/** In `web/index.html`, for the hash of its files. A server that does not know the line sends it as it is. */
const EMPTY = '<meta name="build" content="" />';
/** `make build` writes each file again. For this time after the last change, it can still be at work. */
const SETTLE_MS = 3_000;

/** A hash for the files that the page loads, and one for the code of the server. */
export interface Build {
  page: string;
  server: string;
}

/**
 * Compares the page with the server that answers it. `page` is the hash of the page at its load, `started` is the build at
 * the start of the server, and `disk` the one that a page or a server gets now.
 */
export function compareBuilds(page: string, started: Build, disk: Build): BuildState {
  // An older server has sent this page, and nobody knows what the page has.
  if (page === "") return "same";
  // The server is the newest one, so each other page is from before.
  if (started.server === disk.server) return page === disk.page ? "same" : "old page";
  // The server needs a restart. A page from before the build still fits to it.
  return page === started.page ? "same" : "old server";
}

/** Knows the build of this server and the one on the disk. */
export class Builds {
  private readonly read: () => Map<string, string>;
  private readonly started: Build;
  /** The state of the files at the last look, so that the server reads them again only after a change. */
  private seen = "";
  private last: Build = { page: "", server: "" };
  private newest = 0;

  /** `files` returns the path of each file by its name, with "page/" or "server/" at the start. */
  constructor(files: () => Map<string, string> = findFiles) {
    this.read = files;
    this.started = this.disk();
  }

  /** Undefined while somebody writes the files. Without that, each build would look like another one for a moment. */
  compare(page: string, now = Date.now()): BuildState | undefined {
    const disk = this.disk();
    const age = now - this.newest;
    return age >= 0 && age < SETTLE_MS ? undefined : compareBuilds(page, this.started, disk);
  }

  /** Writes the hash of the files into the page. */
  mark(html: string): string {
    return html.replace(EMPTY, EMPTY.replace('""', `"${this.disk().page}"`));
  }

  private disk(): Build {
    const files = [...this.read()].sort(([a], [b]) => (a < b ? -1 : 1));
    this.newest = 0;
    const seen = files.map(([name, path]) => {
      // Not "mtime", because an archive sets it.
      const { ctimeMs = 0, size = -1 } = statSync(path, { throwIfNoEntry: false }) ?? {};
      this.newest = Math.max(this.newest, ctimeMs);
      return `${name} ${ctimeMs} ${size}`;
    });
    if (seen.join("\n") !== this.seen) {
      this.last = { page: hashOf(files, "page/"), server: hashOf(files, "server/") };
      this.seen = seen.join("\n");
    }
    return this.last;
  }
}

/** The names have no path of this computer, and only the content counts. So the same build again has the same hash. */
function hashOf(files: [name: string, path: string][], start: string): string {
  const hash = createHash("sha256");
  for (const [name, path] of files) if (name.startsWith(start)) hash.update(`${name}\0${contentHash(path)}\n`);
  return hash.digest("hex").slice(0, 16);
}

function contentHash(path: string): string {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return "missing";
  }
}

function findFiles(): Map<string, string> {
  // The code that runs: dist/, or src/ in a test.
  const root = join(import.meta.dirname, "..");
  const server = ["", "web"].flatMap((directory) => {
    return listScripts(join(root, directory)).map((name): [string, string] => [`server/${directory}/${name}`, join(root, directory, name)]);
  });
  return new Map([...pageFiles().map(([name, path]): [string, string] => [`page/${name}`, path]), ...server]);
}
