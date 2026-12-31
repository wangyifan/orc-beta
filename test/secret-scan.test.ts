import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

const PROJECT = join(import.meta.dirname, "..");
const VERSION = /^version=(.+)$/m.exec(readFileSync(join(PROJECT, "scripts/gitleaks.sh"), "utf8"))?.[1];

/** Finds an added line with FAKE-SECRET in the same git output that gitleaks reads. */
const FAKE_GITLEAKS = `#!/bin/sh
for argument in "$@"; do
  case "$argument" in
    --staged) text=$(git diff -U0 --staged .) ;;
    --log-opts=*"  "* | --log-opts=*" ") echo "1:00PM ERR [git] an empty argument" ;;
    --log-opts=*) text=$(git log -p -U0 \${argument#--log-opts=}) || echo "1:00PM ERR [git] fatal" ;;
  esac
done
if printf '%s' "$text" | grep -q '^+.*FAKE-SECRET'; then echo "RuleID: fake"; exit 3; fi
echo "no leaks found"
`;

let root: string;
let repo: string;
let program: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "orc scan-")));
  repo = join(root, "a clone");
  const cache = join(root, "cache");
  program = join(cache, `orc/gitleaks-${VERSION}/gitleaks`);
  // Without the GIT_* variables, the tests also work inside a git hook.
  env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  Object.assign(env, { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "home"), XDG_CACHE_HOME: cache });
  for (const who of ["AUTHOR", "COMMITTER"]) {
    Object.assign(env, { [`GIT_${who}_NAME`]: "t", [`GIT_${who}_EMAIL`]: "t@example.com" });
  }
  mkdirSync(join(cache, `orc/gitleaks-${VERSION}`), { recursive: true });
  writeFileSync(program, FAKE_GITLEAKS, { mode: 0o755 });

  ok(git(root, "init", "-q", "--bare", "remote.git"));
  ok(git(root, "init", "-q", "-b", "main", repo));
  ok(git(repo, "remote", "add", "origin", join(root, "remote.git")));
  copyFiles(repo);
  ok(commit("base"));
});

afterEach(() => rmSync(root, { recursive: true }));

function run(cwd: string, program: string, ...args: string[]) {
  const { status, stdout, stderr } = spawnSync(program, args, { cwd, env, encoding: "utf8" });
  return { status, output: stdout + stderr };
}

const git = (cwd: string, ...args: string[]) => run(cwd, "git", ...args);
const makeHooks = (cwd = repo) => run(cwd, "scripts/hooks.sh");
const hooksPath = (cwd = repo) => git(cwd, "config", "--get", "core.hooksPath").output.trim();

function ok(result: { status: number | null; output: string }): void {
  assert.equal(result.status, 0, result.output);
}

function refused(result: { status: number | null; output: string }, message: RegExp): void {
  assert.notEqual(result.status, 0, "the command must fail");
  assert.match(result.output, message);
}

function copyFiles(to: string): void {
  for (const name of [".githooks", "scripts"]) cpSync(join(PROJECT, name), join(to, name), { recursive: true });
}

/** Writes the text to a file and commits it. */
function commit(text: string, { cwd = repo, file = "file.txt", flags = [] as string[] } = {}) {
  writeFileSync(join(cwd, file), `${text}\n`);
  ok(git(cwd, "add", "."));
  return git(cwd, "commit", "-qm", "test: x", ...flags);
}

const FOUND = /found a secret/;
const unchecked = { flags: ["--no-verify"] };

test("pre-commit scans the staged changes only", () => {
  ok(makeHooks());
  ok(commit("clean"));
  refused(commit("FAKE-SECRET"), FOUND);

  writeFileSync(join(repo, "file.txt"), "staged\n");
  ok(git(repo, "add", "."));
  writeFileSync(join(repo, "file.txt"), "FAKE-SECRET\n");
  ok(git(repo, "commit", "-qm", "test: partly staged"));
  refused(git(repo, "commit", "-qam", "test: all"), FOUND);
  refused(git(repo, "commit", "-qm", "test: one file", "file.txt"), FOUND);
  refused(git(join(repo, "scripts"), "commit", "-qam", "test: another directory"), FOUND);
});

test("the hooks work in a worktree, and a branch without .githooks commits as before", () => {
  ok(makeHooks());
  const worktree = join(root, "a worktree");
  ok(git(repo, "worktree", "add", "-q", worktree, "-b", "task"));
  refused(commit("FAKE-SECRET", { cwd: worktree }), FOUND);
  ok(commit("FAKE-SECRET", { cwd: worktree, ...unchecked }));
  refused(git(worktree, "push", "-q", "origin", "task"), FOUND);

  ok(git(worktree, "switch", "-q", "--orphan", "old"));
  ok(commit("FAKE-SECRET", { cwd: worktree }));
});

test("pre-push scans what the remote does not have", () => {
  ok(makeHooks());
  ok(git(repo, "push", "-q", "origin", "main"));
  ok(git(repo, "branch", "clean"));
  ok(commit("FAKE-SECRET", unchecked));
  ok(commit("removed"));
  refused(git(repo, "push", "-q", "origin", "main"), FOUND);
  refused(git(repo, "push", "-q", "origin", "main:new"), FOUND);
  refused(git(repo, "push", "-q", "origin", "clean", "main"), FOUND);
  refused(git(repo, "push", "-q", join(root, "remote.git"), "main"), FOUND);
  ok(git(repo, "tag", "-am", "x", "v1"));
  refused(git(repo, "push", "-q", "origin", "v1"), FOUND);
  ok(git(repo, "push", "-q", "origin", "clean"));

  // The remote has the secret now, so a new branch on top of it has nothing new.
  ok(git(repo, "push", "-q", "--no-verify", "origin", "main"));
  ok(commit("next"));
  ok(git(repo, "push", "-q", "origin", "main:next"));

  // A force push, first with a secret and then without one.
  ok(git(repo, "switch", "-q", "clean"));
  ok(commit("FAKE-SECRET 2", unchecked));
  refused(git(repo, "push", "-q", "--force", "origin", "clean:main"), FOUND);
  ok(commit("clean", { flags: ["--amend"] }));
  ok(git(repo, "push", "-q", "--force", "origin", "clean:main"));
  ok(git(repo, "push", "-q", "origin", "--delete", "next"));
});

test("pre-push works if somebody else pushed, and refuses what it cannot scan", () => {
  ok(makeHooks());
  ok(git(repo, "push", "-q", "origin", "main"));
  const other = join(root, "other");
  ok(git(root, "clone", "-q", "-b", "main", "remote.git", other));
  ok(commit("other", { cwd: other }));
  ok(git(other, "push", "-q", "origin", "main"));
  ok(commit("mine"));
  ok(git(repo, "push", "-q", "--force", "origin", "main"));

  ok(git(repo, "tag", "blob", "HEAD:file.txt"));
  refused(git(repo, "push", "-q", "origin", "blob"), /refs\/tags\/blob is not a commit/);
});

test("a scan that fails or cannot start is not a pass", () => {
  ok(makeHooks());
  // gitleaks exits with 0 if git fails.
  refused(run(repo, "scripts/gitleaks.sh", "history", "d".repeat(40)), /the scan failed/);
  refused(run(repo, "scripts/gitleaks.sh", "history", ""), /needs a revision/);
  writeFileSync(program, "#!/bin/sh\nexit 1\n");
  refused(commit("clean"), /the scan failed/);
  rmSync(program);
  refused(commit("clean"), /Run `make hooks`/);
  ok(commit("clean", unchecked));
  refused(git(repo, "push", "-q", "origin", "main"), /Run `make hooks`/);
});

test("the setup changes only the config of the clone, and can run twice", () => {
  ok(makeHooks());
  ok(makeHooks());
  assert.equal(hooksPath(), ".githooks");
  assert.ok(!existsSync(join(root, "home")), "the setup must not write to HOME");
  const second = join(root, "second");
  ok(git(root, "init", "-q", second));
  ok(commit("FAKE-SECRET", { cwd: second }));
});

test("the setup does not switch off other hooks", () => {
  writeFileSync(join(repo, ".git/hooks/post-commit"), "#!/bin/sh\n", { mode: 0o755 });
  refused(makeHooks(), /post-commit is active/);
  assert.equal(hooksPath(), "");
  rmSync(join(repo, ".git/hooks/post-commit"));
  ok(git(repo, "config", "core.hooksPath", "other"));
  refused(makeHooks(), /core.hooksPath is "other" already/);
  assert.equal(hooksPath(), "other");
});

test("the setup refuses a copy of the files in another repo", () => {
  const second = join(root, "second");
  ok(git(root, "init", "-q", second));
  copyFiles(second);
  refused(makeHooks(second), /not the root of a clone of orc/);
  const below = join(second, "vendor/orc");
  copyFiles(below);
  ok(git(second, "add", "."));
  refused(makeHooks(below), /not the root of a clone of orc/);
  assert.equal(hooksPath(second), "");
});
