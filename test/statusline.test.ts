import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, test } from "node:test";
import { sessionFiles } from "../src/state.ts";
import { readUsage, usageFile } from "../src/usage.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;
let command: string;

beforeEach(async () => {
  f = new Fixture();
  await f.startWorker();
  const settings = JSON.parse(readFileSync(sessionFiles(f.home, "web", "t").settings, "utf8"));
  assert.deepEqual(Object.keys(settings.statusLine), ["type", "command"], "the other fields of the user stay");
  command = settings.statusLine.command.replace("/src/cli.js", "/src/cli.ts");
});

afterEach(() => f.dispose());

const soon = Math.floor(Date.now() / 1000) + 3600;
const INPUT = { session_id: "abc", rate_limits: { five_hour: { used_percentage: 12, resets_at: soon }, seven_day: { used_percentage: 34, resets_at: soon + 90_000 } } };

/** Runs the command as Claude Code does. */
function run(input = JSON.stringify(INPUT), env: NodeJS.ProcessEnv = {}) {
  const all = { PATH: `${join(f.root, "bin")}:/usr/bin:/bin`, HOME: join(f.root, "user"), COLUMNS: "120", NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE, ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: "t", ...env };
  const { status, stdout, stderr } = spawnSync("/bin/sh", ["-c", command], { cwd: f.worktree("t"), env: all, input, encoding: "utf8" });
  return { status, stdout, stderr };
}

function setStatusLine(file: string, statusLine: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ statusLine }));
}

const QUIET = { status: 0, stdout: "", stderr: "" };
const log = () => (existsSync(join(f.home, "logs/hooks.log")) ? readFileSync(join(f.home, "logs/hooks.log"), "utf8") : "");

/** Answers `claude auth status`. */
const answerAuth = (answer: string) => writeFileSync(f.claude, `#!/bin/sh\n[ "$*" = "auth status" ] && echo '${answer}'\n`, { mode: 0o755 });

test("the status line records the limits with the account, prints nothing and saves nothing else", async () => {
  answerAuth(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "ada@example.com", orgId: "org-1", planTier: "pro" }));
  assert.deepEqual(run(), QUIET);
  const account = () => JSON.parse(readFileSync(usageFile(f.home), "utf8")).periods[0].account;
  for (let i = 0; i < 100 && !account(); i++) await sleep(50);
  const usage = readUsage(f.home, account());
  assert.deepEqual([usage.five_hour?.used, usage.seven_day?.used], [12, 34]);
  assert.doesNotMatch(readFileSync(usageFile(f.home), "utf8"), /abc|ada|example|org-1/);
  assert.equal(log(), "");
});

test("a failure prints nothing and ends with 0", async () => {
  for (const input of ["", "{", "null", '{"rate_limits": 5}']) assert.deepEqual(run(input), QUIET);
  assert.match(log(), /statusline web\/t: the input is not JSON\n/);
  assert.deepEqual(run(JSON.stringify(INPUT), { ORC_HOME: "" }), QUIET);
  assert.deepEqual(run(JSON.stringify(INPUT), { ORC_HOME: "/dev/null/x" }), QUIET);
  assert.ok(!existsSync(usageFile(f.home)));
});

test("a login without an email leaves the account open, and the log has no part of the answer", async () => {
  answerAuth(JSON.stringify({ loggedIn: true, authMethod: "api_key", email: "ada@example.com" }));
  assert.deepEqual(run(), QUIET);
  for (let i = 0; i < 100 && log() === ""; i++) await sleep(50);
  assert.match(log(), /names no claude.ai account/);
  assert.doesNotMatch(log(), /ada/);
  assert.equal(JSON.parse(readFileSync(usageFile(f.home), "utf8")).periods[0].account, undefined);
});

test("the status line of the user gets the same input and environment, and its output is on the screen", () => {
  const user = join(f.root, "user/.claude/settings.json");
  setStatusLine(user, { type: "command", command: 'input=$(cat); printf "%s\\n%s %s\\n" "$input" "$COLUMNS" "$PWD"; echo note >&2', padding: 2 });
  const input = JSON.stringify({ ...INPUT, text: "ä 'x' $HOME" });
  assert.deepEqual(run(input), { status: 0, stdout: `${input}\n120 ${f.worktree("t")}\n`, stderr: "note\n" });
  assert.deepEqual(JSON.parse(readFileSync(usageFile(f.home), "utf8")).periods.length, 1);
  assert.equal(run("no JSON").stdout, `no JSON\n120 ${f.worktree("t")}\n`);
  // Claude Code shows nothing if a command fails.
  setStatusLine(user, { type: "command", command: "echo half; exit 3" });
  assert.deepEqual(run(), QUIET);
  setStatusLine(user, { type: "command", command: "/nonexistent/line.sh" });
  assert.deepEqual([run().status, run().stdout], [0, ""]);
});

test("the settings of the user, the project and the main checkout have the order of Claude Code", () => {
  const set = (file: string, name: string) => setStatusLine(file, { type: "command", command: `echo ${name}` });
  const worktree = f.worktree("t");
  set(join(f.root, "user/.claude/settings.json"), "user");
  assert.equal(run().stdout, "user\n");
  set(join(f.claudeConfig, "settings.json"), "config-dir");
  assert.equal(run(undefined, { CLAUDE_CONFIG_DIR: f.claudeConfig }).stdout, "config-dir\n");
  // Claude Code reads the shared file only from the worktree.
  set(join(f.repo, ".claude/settings.json"), "main-shared");
  assert.equal(run().stdout, "user\n");
  set(join(worktree, ".claude/settings.json"), "shared");
  assert.equal(run().stdout, "shared\n");
  setStatusLine(join(worktree, ".claude/settings.local.json"), { padding: 2 });
  assert.equal(run().stdout, "shared\n", "a file without a command");
  set(join(worktree, ".claude/settings.local.json"), "local");
  assert.equal(run().stdout, "local\n");
  set(join(f.repo, ".claude/settings.local.json"), "main-local");
  assert.equal(run().stdout, "main-local\n");
  writeFileSync(join(f.repo, ".claude/settings.local.json"), "{");
  assert.equal(run().stdout, "local\n", "a broken file");
});
