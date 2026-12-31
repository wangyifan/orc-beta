import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { runNew } from "../src/new.ts";
import { readState, sessionFiles } from "../src/state.ts";
import { Fixture } from "./fixture.ts";

const BOOM = { code: 1, stdout: "", stderr: "boom" };
let f: Fixture;

beforeEach(() => {
  f = new Fixture();
});

afterEach(() => f.dispose());

/** Writes a file in the fixture root and returns its path. */
function file(name: string, text: string): string {
  writeFileSync(join(f.root, name), text);
  return join(f.root, name);
}

test("creates the worktree, branch, state file and session", async () => {
  const output = await f.run(runNew, "web", "fix-auth");
  const worktree = f.worktree("fix-auth");
  assert.equal(f.git(worktree, "branch", "--show-current"), "orc/web/fix-auth");
  const files = sessionFiles(f.home, "web", "fix-auth");
  const { created, changed, write, ...state } = readState(files.state);
  assert.deepEqual(state, {
    ...{ role: "worker", domain: "web", repo: "app", branch: "orc/web/fix-auth" },
    ...{ directory: worktree, status: "starting" },
  });
  assert.ok(changed >= created);
  assert.ok(write);
  assert.ok(Math.abs(Date.now() - Date.parse(created)) < 60_000);
  assert.deepEqual(f.calls.map((call) => call.args), [
    [
      ...["start-server", ";", "set-option", "-g", "window-size", "latest", ";"],
      ...["new-session", "-d", "-x", "120", "-y", "50", "-s", "fix-auth", "-c", worktree],
      ...["-e", `ORC_HOME=${f.home}`, "-e", "ORC_DOMAIN=web", "-e", "ORC_SESSION=fix-auth"],
      ...[f.claude, "--settings", files.settings, "--append-system-prompt-file", files.persona],
    ],
  ]);
  assert.match(output, /^created web\/fix-auth\n.*orc\/web\/fix-auth \(from main [0-9a-f]+\)/);
});

/** The model and effort options in the last command that started claude. */
function launched(): string[] {
  const args = f.calls.at(-1)?.args ?? [];
  return args.slice(args.indexOf(f.claude) + 1, args.indexOf("--settings"));
}

test("starts claude with the model and effort of the domain, and an option wins over each", async () => {
  f.maxWorkers = f.domains.web!.maxWorkers = 9;
  f.domains.web!.worker = { model: "opus", effort: "high" };
  const cases: [string[], string, string][] = [
    [[], "opus", "high"],
    [["--effort", "max"], "opus", "max"],
    [["--model", "claude-sonnet-5-6"], "claude-sonnet-5-6", "high"],
    [["--model=sonnet", "--effort=low"], "sonnet", "low"],
  ];
  for (const [index, [options, model, effort]] of cases.entries()) {
    await f.run(runNew, "web", `t${index}`, ...options);
    assert.deepEqual(launched(), ["--model", model, "--effort", effort]);
    const state = readState(sessionFiles(f.home, "web", `t${index}`).state);
    assert.ok(state.role === "worker");
    assert.deepEqual([state.model, state.effort], [model, effort]);
  }
  f.domains.web!.worker = {};
  await f.run(runNew, "web", "only-effort", "--effort", "low");
  assert.deepEqual(launched(), ["--effort", "low"]);
});

test("a variable of the shell or a repo cannot change the effort of a worker", async () => {
  const variable = (task: string) => JSON.parse(readFileSync(sessionFiles(f.home, "web", task).settings, "utf8")).env.CLAUDE_CODE_EFFORT_LEVEL;
  await f.run(runNew, "web", "a");
  assert.equal(variable("a"), undefined, "without an effort, the variable is the choice of the user");
  await f.run(runNew, "web", "b", "--effort", "high");
  assert.equal(variable("b"), "");
});

test("writes the permission rules of the domain to the settings of the session", async () => {
  f.domains.web?.allow.push("Bash(make test)");
  await f.run(runNew, "web", "t");
  const settings = JSON.parse(readFileSync(sessionFiles(f.home, "web", "t").settings, "utf8"));
  assert.equal(settings.permissions.allow[0], "Bash(make test)");
  assert.equal(settings.autoMemoryEnabled, false);
});

test("copies ignored files of the main checkout, readable only by the user", async () => {
  writeFileSync(join(f.repo, ".git/info/exclude"), "*.local\n");
  mkdirSync(join(f.repo, "sub"));
  writeFileSync(join(f.repo, ".env.local"), "KEY=1", { mode: 0o664 });
  writeFileSync(join(f.repo, "sub/x.local"), "2");
  Object.assign(f.domains.web!.copy, { app: [".env.local", "sub/x.local"] });
  await f.run(runNew, "web", "t");
  const copy = join(f.worktree("t"), ".env.local");
  assert.equal(readFileSync(copy, "utf8"), "KEY=1");
  assert.equal(statSync(copy).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(f.worktree("t"), "sub/x.local"), "utf8"), "2");
  assert.equal(f.git(f.worktree("t"), "status", "--short"), "");
  assert.match(readFileSync(sessionFiles(f.home, "web", "t").persona, "utf8"), /into a worktree:\n- app: \.env\.local\n- app: sub/);
});

test("refuses to copy a missing file or a file that git does not ignore", async () => {
  Object.assign(f.domains.web!.copy, { app: ["secret.txt"] });
  writeFileSync(join(f.repo, "secret.txt"), "x");
  await assert.rejects(f.run(runNew, "web", "t"), /cannot copy secret\.txt: git does not ignore it/);
  writeFileSync(join(f.repo, ".git/info/exclude"), "secret.txt\n");
  rmSync(join(f.repo, "secret.txt"));
  await assert.rejects(f.run(runNew, "web", "t"), /cannot copy secret\.txt: ENOENT/);
  assert.equal(f.git(f.repo, "worktree", "list").split("\n").length, 1);
  assert.deepEqual(readdirSync(join(f.home, "web/state")), []);
});

test("two tasks in one repo do not touch each other's files", async () => {
  await f.run(runNew, "web", "one");
  await f.run(runNew, "web", "two");
  writeFileSync(join(f.worktree("one"), "file.txt"), "changed\n");
  assert.equal(readFileSync(join(f.worktree("two"), "file.txt"), "utf8"), "base\n");
  assert.equal(readFileSync(join(f.repo, "file.txt"), "utf8"), "base\n");
  assert.deepEqual(f.sessions["orc-web"], ["one", "two"]);
});

test("passes the prompt to claude unchanged, below a line with the sender", async () => {
  const prompt = "- fix `this` \"now\"\n$HOME 'x' \\n\n";
  writeFileSync(f.claude, `#!/bin/sh\nprintf '%s|' "$@"\n`);
  await f.run(runNew, "web", "t", "--prompt", file("prompt.md", prompt));
  const args = f.calls[0]?.args ?? [];
  const [program = "", ...rest] = args.slice(args.indexOf("sh"));
  const { settings, persona } = sessionFiles(f.home, "web", "t");
  const expected = ["--settings", settings, "--append-system-prompt-file", persona, "--", `[orc] Task from the user:\n\n${prompt.trimEnd()}`];
  assert.equal(execFileSync(program, rest, { encoding: "utf8" }), `${expected.join("|")}|`);
});

test("starts from the default branch, not from the current checkout", async () => {
  f.git(f.repo, "checkout", "-qb", "feature");
  f.commit(f.repo, "feature");
  await f.run(runNew, "web", "t");
  assert.equal(f.git(f.repo, "rev-parse", "orc/web/t"), f.git(f.repo, "rev-parse", "main"));
});

test("reads the default branch name from origin and sets no upstream", async () => {
  const clone = join(f.root, "clone");
  f.git(f.root, "clone", "-q", f.initRepo("origin", "trunk"), clone);
  f.git(clone, "checkout", "-q", "--detach");
  f.git(clone, "branch", "-qD", "trunk");
  f.addDomain("web", { clone });
  assert.match(await f.run(runNew, "web", "t"), /\(from origin\/trunk /);
  assert.equal(f.git(clone, "for-each-ref", "--format=%(upstream)", "refs/heads/orc/web/t"), "");
});

test("refuses a duplicate task and keeps the first one", async () => {
  await f.run(runNew, "web", "t");
  await assert.rejects(f.run(runNew, "web", "t"), /the name "t" is taken\. Choose another name \(tmux session "t" already exists/);
  f.sessions["orc-web"] = []; // The session exited, but its worktree and state are still there.
  await assert.rejects(f.run(runNew, "web", "t"), /Choose another name \(session already exists .*state\/t\.json/);
  assert.ok(existsSync(join(f.worktree("t"), "file.txt")));
  assert.ok(existsSync(join(f.home, "web/state/t.json")));
});

test("only one of two parallel calls with the same name succeeds", async () => {
  const results = await Promise.allSettled([f.run(runNew, "web", "t"), f.run(runNew, "web", "t")]);
  assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  assert.ok(existsSync(join(f.worktree("t"), "file.txt")));
});

test("removes everything it created if tmux fails", async () => {
  f.intercept = () => BOOM;
  const prompt = file("prompt.md", "hi");
  await assert.rejects(f.run(runNew, "web", "t", "--prompt", prompt), /tmux new-session failed .*boom/);
  assert.equal(f.git(f.repo, "branch", "--list", "orc/web/t"), "");
  assert.equal(f.git(f.repo, "worktree", "list").split("\n").length, 1);
  assert.ok(!existsSync(join(f.home, "web/worktrees/t")));
  assert.deepEqual(readdirSync(join(f.home, "web/state")), []);
});

test("reports the first error and what the cleanup could not remove", async () => {
  f.intercept = () => {
    f.git(f.repo, "worktree", "lock", f.worktree("t"));
    return BOOM;
  };
  await assert.rejects(f.run(runNew, "web", "t"), /new-session failed .*boom\n {2}cleanup failed: git worktree/);
  assert.ok(!existsSync(join(f.home, "web/state/t.json")));
});

test("keeps a branch that existed before", async () => {
  f.git(f.repo, "branch", "orc/web/t");
  await assert.rejects(f.run(runNew, "web", "t"), /Choose another name \(branch orc\/web\/t already exists in/);
  assert.notEqual(f.git(f.repo, "branch", "--list", "orc/web/t"), "");
  assert.ok(!existsSync(join(f.home, "web")));
});

test("rejects bad input before it creates anything", async () => {
  f.addDomain("two", { app: f.repo, api: f.repo });
  f.addDomain("broken", { bin: join(f.root, "bin") });
  const cases: [string[], RegExp][] = [
    [["web"], /expected <domain> and <task>/],
    [["web", "a", "b"], /expected <domain> and <task>/],
    [["constructor", "t"], /unknown domain "constructor" \(known domains: web, two, broken\)/],
    [["web", "Fix.Auth"], /task name "Fix\.Auth" must match/],
    [["web", "lead"], /reserved/],
    [["two", "t"], /--repo is required \(repos of two: app, api\)/],
    [["two", "t", "--repo", "nope"], /unknown repo "nope"/],
    [["web", "t", "--prompt", join(f.root, "missing.md")], /cannot read the prompt: ENOENT/],
    [["web", "t", "--prompt", file("empty.md", "\n")], /the prompt is empty/],
    [["web", "t", "--prompt", file("big.md", "x".repeat(128 * 1024))], /larger than 130048 bytes/],
    [["web", "t", "--effort", "highest"], /--effort must be one of low, medium, high, xhigh, max/],
    [["web", "t", "--effort="], /--effort must be one of/],
    [["web", "t", "--model=--dangerously-skip-permissions"], /--model must be the name of a model/],
    [["web", "t", "--model", "-p"], /'--model' argument is ambiguous/],
    [["web", "t", "--model", "opus high"], /--model must be the name of a model/],
    [["broken", "t"], /git for-each-ref failed in .*bin/],
  ];
  for (const [args, message] of cases) await assert.rejects(f.run(runNew, ...args), message);
  assert.deepEqual(readdirSync(f.home), []);
  assert.deepEqual(f.calls, []);
});
