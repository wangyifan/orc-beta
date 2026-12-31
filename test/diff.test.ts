import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { composeReview } from "../src/browser/review.ts";
import { parsePatch, readDiff } from "../src/diff.ts";
import { runNew } from "../src/new.ts";
import type { DiffFile, DiffLine } from "../src/web/api.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;
let worktree: string;

beforeEach(async () => {
  f = new Fixture();
  for (const name of ["old.ts", "gone.ts", "same.ts"]) writeFileSync(join(f.repo, name), `${name === "old.ts" ? "zero" : "one"}\ntwo\nthree\nfour\n`);
  commit(f.repo);
  await f.run(runNew, "web", "t");
  worktree = f.worktree("t");
});

afterEach(() => f.dispose());

const git = (directory: string, ...args: string[]) => execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" });
const write = (name: string, content: string | Buffer) => writeFileSync(join(worktree, name), content);
const read = async () => (await readDiff(f.repo, worktree)).files;

function commit(directory: string): void {
  git(directory, "add", "-A");
  git(directory, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "x");
}

function show({ hunks }: DiffFile): string[] {
  return hunks.flatMap(({ lines }) => lines.map(({ kind, line, text }) => `${{ same: " ", added: "+", removed: "-" }[kind]}${line} ${text}`));
}

test("shows commits, uncommitted changes and new files against the start of the branch", async () => {
  write("same.ts", "one\nTWO\nthree\nfour\n");
  renameSync(join(worktree, "old.ts"), join(worktree, "new name.ts"));
  commit(worktree);
  write("same.ts", "one\nTWO\nthree\nfour\n-- five\n");
  rmSync(join(worktree, "gone.ts"));
  write("ünï\t.ts", "x\ny");
  // A later commit of the default branch is not a change of the worker.
  writeFileSync(join(f.repo, "later.ts"), "x\n");
  commit(f.repo);

  const files = await read();
  assert.deepEqual(
    files.map(({ path, oldPath, status, uncommitted, added, removed }) => [path, oldPath, status, uncommitted, added, removed]),
    [
      ["gone.ts", undefined, "deleted", true, 0, 4],
      ["new name.ts", "old.ts", "renamed", false, 0, 0],
      ["same.ts", undefined, "changed", true, 2, 1],
      ["ünï\t.ts", undefined, "added", true, 2, 0],
    ],
  );
  assert.deepEqual(show(files[2]!), [" 1 one", "-2 two", "+2 TWO", " 3 three", " 4 four", "+5 -- five"]);
  assert.deepEqual(show(files[3]!), ["+1 x", "+2 y"]);
  assert.equal((await readDiff(f.repo, worktree)).base, "main");
});

test("does not depend on the git settings of the user, and changes nothing in the worktree", async () => {
  write("same.ts", "one\n");
  for (const [name, value] of [["diff.noprefix", "true"], ["color.ui", "always"], ["diff.external", "false"], ["diff.renames", "false"]] as const) git(f.repo, "config", name, value);
  const before = git(worktree, "status", "--porcelain");
  assert.deepEqual((await read()).map(({ path, removed }) => [path, removed]), [["same.ts", 3]]);
  assert.equal(git(worktree, "status", "--porcelain"), before);
});

test("says why a file has no lines", async () => {
  write("binary", Buffer.from([1, 0, 2]));
  write("large.txt", "x".repeat(600 * 1024));
  write("long.txt", "x\n".repeat(3_001));
  write("empty", "");
  symlinkSync("/etc/passwd", join(worktree, "link"));
  chmodSync(join(worktree, "same.ts"), 0o755);
  const files = await read();
  assert.deepEqual(files.map(({ path, note, hunks }) => [path, note, hunks.length]), [
    ["binary", "A binary file.", 0],
    ["empty", undefined, 0],
    ["large.txt", "The file has 600 KB. That is too much to show.", 0],
    ["link", "Not a regular file.", 0],
    ["long.txt", "The diff has 3001 lines. That is too much to show.", 0],
    ["same.ts", "The file mode has changed.", 0],
  ]);
});

test("a content line that looks like a header stays a content line", () => {
  const patch = ["diff --git a/a b/a", "--- a/a", "+++ b/a", "@@ -1,2 +1,2 @@ f()", "--- x", "+++ y", " diff --git a/b b/b", "\\ No newline at end of file", ""].join("\n");
  const files = parsePatch(patch);
  assert.deepEqual(files.map(show), [["-1 -- x", "+1 ++ y", " 2 diff --git a/b b/b"]]);
  assert.equal(files[0]?.hunks[0]?.heading, "f()");
});

test("all notes go into one prompt with the place and the line", () => {
  const line = (kind: DiffLine["kind"], line: number, text: string) => ({ kind, line, text });
  assert.equal(
    composeReview([
      { path: "src/a.ts", line: line("added", 12, "  const a = 1;"), text: " Use let.\nAnd b. " },
      { path: "src/a.ts", line: line("removed", 3, "old()"), text: "Keep this." },
      { path: "b.md", line: line("same", 1, ""), text: "Add a title." },
    ]),
    `Review of your changes. Address each note:

- b.md:1 - Add a title.
- src/a.ts:3 (removed line) - Keep this.
  > old()
- src/a.ts:12 - Use let.
  And b.
  > const a = 1;`,
  );
});
