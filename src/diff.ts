import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { OrcError } from "./errors.ts";
import { defaultBranchRefs, git, gitOutput } from "./git.ts";
import { runProcess } from "./process.ts";
import type { DiffFile, DiffHunk, DiffLine, DiffView } from "./web/api.ts";

const MAX_FILE_LINES = 3_000;
const MAX_LINES = 12_000;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_LINE_LENGTH = 1_000;

/** The options undo settings of the user that change the format. Without the lock, a commit of the agent cannot fail. */
const DIFF = ["--no-optional-locks", "-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U3"];
const BRANCH_DIFF = [...DIFF, "-M", "--src-prefix=a/", "--dst-prefix=b/"];

/** Reads all changes of a worktree since its branch left the default branch: commits, uncommitted changes and new files. */
export async function readDiff(repo: string, worktree: string): Promise<DiffView> {
  const [base] = await defaultBranchRefs(repo);
  const start = await git(worktree, ["merge-base", "HEAD", base]);
  const [patch, uncommitted, untracked] = await Promise.all([
    gitOutput(worktree, [...BRANCH_DIFF, start, "--"]),
    gitOutput(worktree, ["--no-optional-locks", "diff", "--name-only", "--no-renames", "-z", "HEAD", "--"]),
    gitOutput(worktree, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  const changed = new Set(uncommitted.split("\0"));
  const files = parsePatch(patch).map((file) => ({ ...file, uncommitted: changed.has(file.path) }));
  // The name of a directory is another repo in the worktree.
  const added = untracked.split("\0").filter((path) => path !== "" && !path.endsWith("/"));
  files.push(...added.map((path) => readNewFile(worktree, path)));
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { base, files: files.map(limitLines()) };
}

/**
 * Compares two sets of files, by name. It cuts nothing, because the user approves what it shows. A file with a new name
 * is one that is gone and one that is new.
 */
export async function diffTexts(before: Map<string, string>, after: Map<string, string>): Promise<DiffFile[]> {
  const root = mkdtempSync(join(tmpdir(), "orc-diff-"));
  try {
    for (const [side, files] of [["a", before], ["b", after]] as const) {
      mkdirSync(join(root, side));
      for (const [name, text] of files) {
        mkdirSync(dirname(join(root, side, name)), { recursive: true });
        writeFileSync(join(root, side, name), text);
      }
    }
    // The directories have the names of the prefixes that parsePatch() knows. "--text", because the files are text.
    const { code, stdout, stderr } = await runProcess("git", ["-C", root, ...DIFF, "--no-renames", "--text", "--no-prefix", "--no-index", "a", "b"]);
    // 1 means that there is a difference.
    if (code > 1) throw new OrcError(`git diff failed: ${stderr.trim()}`);
    return parsePatch(stdout, Infinity);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Parses the output of `git diff`. */
export function parsePatch(patch: string, maxLineLength = MAX_LINE_LENGTH): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | undefined;
  let hunk: DiffHunk | undefined;
  let [oldLine, newLine, oldLeft, newLeft] = [0, 0, 0, 0];
  const add = (kind: DiffLine["kind"], line: number, text: string) => {
    hunk?.lines.push({ kind, line, text: text.length <= maxLineLength ? text : `${text.slice(0, maxLineLength)}…` });
  };

  for (const line of patch.split("\n")) {
    const text = line.slice(1);
    // The counts tell where a hunk ends. Its lines can look like a header.
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith("+")) {
        add("added", newLine++, text);
        newLeft--;
        if (file) file.added++;
      } else if (line.startsWith("-")) {
        add("removed", oldLine++, text);
        oldLeft--;
        if (file) file.removed++;
      } else if (!line.startsWith("\\")) {
        add("same", newLine++, text);
        oldLine++;
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    const start = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
    if (start) {
      const [, oldStart, oldCount = "1", newStart, newCount = "1", heading = ""] = start;
      [oldLine, newLine, oldLeft, newLeft] = [oldStart, newStart, oldCount, newCount].map(Number) as [number, number, number, number];
      hunk = { heading, lines: [] };
      file?.hunks.push(hunk);
    } else if (line.startsWith("diff --git ")) {
      file = { path: pathOfHeader(line), status: "changed", added: 0, removed: 0, uncommitted: false, hunks: [] };
      files.push(file);
    } else if (file) {
      if (line.startsWith("new file mode")) file.status = "added";
      else if (line.startsWith("deleted file mode")) file.status = "deleted";
      else if (line.startsWith("rename from ")) [file.status, file.oldPath] = ["renamed", unquote(line.slice("rename from ".length))];
      else if (line.startsWith("rename to ")) file.path = unquote(line.slice("rename to ".length));
      else if (line.startsWith("new mode ") && file.status === "changed") file.note = "The file mode has changed.";
      else if (line.startsWith("Binary files ")) file.note = "A binary file.";
    }
  }
  return files;
}

/** The line is `diff --git a/<path> b/<path>`. Both paths are the same, except for a rename. */
function pathOfHeader(line: string): string {
  const names = line.slice("diff --git ".length);
  const second = names.slice((names.length + 1) / 2);
  return unquote(second).slice("b/".length);
}

/** Git quotes a name with special characters, such as a tab or a quote. */
function unquote(name: string): string {
  if (!name.startsWith('"')) return name;
  try {
    return JSON.parse(name) as string;
  } catch {
    return name;
  }
}

function readNewFile(worktree: string, path: string): DiffFile {
  const file: DiffFile = { path, status: "added", added: 0, removed: 0, uncommitted: true, hunks: [] };
  let content: Buffer;
  try {
    const stat = lstatSync(join(worktree, path));
    if (!stat.isFile()) return { ...file, note: "Not a regular file." };
    if (stat.size > MAX_FILE_BYTES) return { ...file, note: `The file has ${Math.round(stat.size / 1024)} KB. That is too much to show.` };
    content = readFileSync(join(worktree, path));
  } catch {
    // The agent has deleted it since git listed it.
    return { ...file, note: "The file is gone." };
  }
  if (content.includes(0)) return { ...file, note: "A binary file." };
  const lines = content.toString("utf8").replace(/\n$/, "").split("\n");
  if (content.length === 0) return file;
  const hunk = { heading: "", lines: lines.map((text, i): DiffLine => ({ kind: "added", line: i + 1, text: text.slice(0, MAX_LINE_LENGTH) })) };
  return { ...file, added: lines.length, hunks: [hunk] };
}

/** A phone cannot show a lock file with 20,000 lines. */
function limitLines(): (file: DiffFile) => DiffFile {
  let left = MAX_LINES;
  return (file) => {
    const count = file.hunks.reduce((sum, { lines }) => sum + lines.length, 0);
    if (count > MAX_FILE_LINES || count > left) return { ...file, hunks: [], note: `The diff has ${count} lines. That is too much to show.` };
    left -= count;
    return file;
  };
}
