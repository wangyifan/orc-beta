import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

const PROJECT = join(import.meta.dirname, "..");
const TYPES = ["feat", "fix", "perf", "docs", "test", "refactor", "build", "ci", "chore"];

let root: string;
let repo: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "orc message-")));
  repo = join(root, "a clone");
  // Without the GIT_* variables, the tests also work inside a git hook.
  env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  Object.assign(env, { HOME: root, XDG_CONFIG_HOME: root, GIT_EDITOR: "true" });
  for (const who of ["AUTHOR", "COMMITTER"]) {
    Object.assign(env, { [`GIT_${who}_NAME`]: "t", [`GIT_${who}_EMAIL`]: "t@example.com" });
  }
  ok(run(root, "git", "init", "-q", "-b", "main", repo));
  cpSync(join(PROJECT, "scripts"), join(repo, "scripts"), { recursive: true });
  cpSync(join(PROJECT, ".githooks/commit-msg"), join(repo, ".githooks/commit-msg"));
  ok(git("config", "core.hooksPath", ".githooks"));
  ok(git("add", "."));
  ok(commit("chore: base"));
});

afterEach(() => rmSync(root, { recursive: true }));

function run(cwd: string, program: string, ...args: string[]) {
  const { status, stdout, stderr } = spawnSync(program, args, { cwd, env, encoding: "utf8" });
  return { status, output: stdout + stderr };
}

const git = (...args: string[]) => run(repo, "git", ...args);
const range = (revisions: string) => run(repo, "scripts/commit-message.sh", "range", revisions);
const commit = (message: string, ...flags: string[]) => git("commit", "-q", "--allow-empty", "-m", message, ...flags);
const subject = () => git("log", "-1", "--format=%s").output.trim();

function ok(result: { status: number | null; output: string }): void {
  assert.equal(result.status, 0, result.output);
}

function refused(result: { status: number | null; output: string }, message: RegExp): void {
  assert.notEqual(result.status, 0, "the command must fail");
  assert.match(result.output, message);
}

/** Writes the text to a file and commits it. */
function change(text: string, message: string): void {
  writeFileSync(join(repo, "file.txt"), `${text}\n`);
  ok(git("add", "."));
  ok(commit(message));
}

test("the hook takes each type, with and without a scope and a !", () => {
  for (const type of TYPES) for (const rest of ["", "(web)", "!", "(web, chat)!"]) ok(commit(`${type}${rest}: a text`));
  ok(commit("fix: 修复 the 🐳\n\nMore text.\n\nBREAKING CHANGE: the key has a new name"));
});

test("the hook refuses another form, and says how to repair it", () => {
  const wrong = ["Add a page", "Feat: x", "feature: x", "feat:x", "feat : x", "feat:", "feat():x", "feat() : x", "feat(web:x", "feat x: y", "feat!!: x", "fixes: x", " feat - x"];
  for (const message of wrong) refused(commit(message), /The first line has the wrong form/);
  refused(commit("Add a page\n\nfeat: only the first line counts"), /commit-msg: "Add a page"/);
  const { output } = commit("Add a page");
  assert.match(output, /<type>\(<scope>\)!: <text>/);
  assert.match(output, /Example: feat\(web\): /);
  assert.equal(subject(), "chore: base");
});

test("the hook reads the file of an editor, with comments", () => {
  const file = join(root, "message");
  const check = (text: string) => {
    writeFileSync(file, text);
    return run(repo, ".githooks/commit-msg", file);
  };
  ok(check("\n# Please enter the message\n\nfeat: x\n# Changes:\n"));
  refused(check("# feat: x\nAdd a page\n"), /"Add a page"/);
  ok(check("# Only comments: git refuses this by itself\n"));
});

test("the hook lets through what git writes by itself", () => {
  change("one", "feat: one");
  ok(git("revert", "--no-edit", "HEAD"));
  assert.equal(subject(), 'Revert "feat: one"');
  ok(git("commit", "-q", "--allow-empty", "--fixup", "HEAD~1"));
  ok(git("commit", "-q", "--allow-empty", "--squash", "HEAD~2", "--no-edit"));

  ok(git("switch", "-q", "-c", "other", "HEAD~1"));
  ok(commit("docs: other"));
  ok(git("switch", "-q", "main"));
  ok(git("merge", "-q", "--no-ff", "--no-edit", "other"));
  assert.equal(subject(), "Merge branch 'other'");
  for (const message of ["Merge remote-tracking branch 'origin/main'", "Merge tag 'v0.1.0'", "Merge pull request #1 from a/b"]) ok(commit(message));
  refused(commit("Merge the two panels"), /wrong form/);
});

test("the hook refuses a revert that semantic-release does not know", () => {
  const hash = "0123456789012345678901234567890123456789";
  ok(commit(`Revert "feat: one"\n\nThis reverts commit ${hash}.`));
  refused(commit('Revert "feat: one"'), /needs the line of git/);
  refused(commit(`Revert "Merge branch 'a'"\n\nThis reverts commit ${hash}, reversing\nchanges made to ${hash}.`), /for a merge, use a type/);
  refused(commit(`Reapply "feat: one"\n\nThis reverts commit ${hash}.`), /Use the type of the change that comes back/);
});

test("a range names each wrong commit, and a commit that still needs a rebase", () => {
  ok(git("switch", "-q", "-c", "task"));
  ok(commit("feat: one"));
  assert.match(range("main..HEAD").output, /^1 commits in main\.\.HEAD have the right form/);
  ok(commit("Old form", "--no-verify"));
  ok(commit("fixup! feat: one"));
  const result = range("main..HEAD");
  refused(result, /"Old form"\n {2}The first line has the wrong form/);
  assert.match(result.output, /"fixup! feat: one"\n {2}Join it with its commit/);
  assert.match(result.output, /2 of 3 commits/);
  assert.doesNotMatch(result.output, /"feat: one"/);
  ok(range("HEAD..HEAD"));
});

test("a range that git does not know is not a pass", () => {
  refused(range("nothing..HEAD"), /nothing\.\.HEAD/);
  refused(run(repo, "scripts/commit-message.sh", "range"), /usage/);
  refused(run(repo, "scripts/commit-message.sh"), /usage/);
});

test("the script, CLAUDE.md and the docs name the same types", () => {
  const read = (file: string) => readFileSync(join(PROJECT, file), "utf8");
  // The first column of the table with the types.
  const rows = (text: string, row: RegExp) => [...text.matchAll(row)].flatMap(([, cell = ""]) => cell.split(",").map((type) => type.replaceAll("`", "").trim()));
  const all = [...TYPES, "feat!", "fix!"];
  const script = read("scripts/commit-message.sh");
  assert.deepEqual(/^types='(.*)'$/m.exec(script)?.[1]?.split("|"), TYPES);
  assert.deepEqual(rows(script, /^ {2}((?:[a-z]+!?, )*[a-z]+!?) {2,}\S/gm), all);
  for (const file of ["CLAUDE.md", "docs/development.md"]) assert.deepEqual(rows(read(file), /^\| ((?:`[a-z]+!?`(?:, )?)+) \|/gm), all, file);
});
