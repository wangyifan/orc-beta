import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { runNew } from "../src/new.ts";
import { runAttach, runLs, runRm } from "../src/sessions.ts";
import { sessionFiles, updateActivity } from "../src/state.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(async () => {
  f = new Fixture();
  writeFileSync(join(f.root, "prompt.md"), "hi");
  await f.run(runNew, "web", "t", "--prompt", join(f.root, "prompt.md"));
  f.calls.length = 0;
});

afterEach(() => f.dispose());

const hasBranch = () => f.git(f.repo, "branch", "--list", "orc/web/t") !== "";

function assertRemoved(): void {
  assert.deepEqual(f.sessions["orc-web"], []);
  assert.equal(f.git(f.repo, "worktree", "list").split("\n").length, 1);
  assert.deepEqual(readdirSync(join(f.home, "web/worktrees")), []);
  assert.deepEqual(readdirSync(join(f.home, "web/state")), []);
}

function assertUntouched(): void {
  assert.deepEqual(f.calls, []);
  assert.ok(existsSync(f.worktree("t")));
  assert.deepEqual(readdirSync(join(f.home, "web/state")), ["t.json", "t.persona.md", "t.prompt.md", "t.settings.json", "t.starts"]);
}

function setCreated(minutesAgo: number): void {
  const path = join(f.home, "web/state/t.json");
  const state = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...state, created: new Date(Date.now() - minutesAgo * 60_000) }));
}

test("ls shows running, exited and untracked sessions of all domains", async () => {
  f.addDomain("data", { app: f.repo });
  await f.run(runNew, "data", "etl");
  f.sessions["orc-data"] = [];
  f.sessions["orc-web"]?.push("lead");
  setCreated(125);
  assert.deepEqual((await f.run(runLs)).split("\n"), [
    "SESSION   REPO  BRANCH        STATUS    AGE",
    "web/lead  -     -             running   -",
    "web/t     app   orc/web/t     starting  2h",
    "data/etl  app   orc/data/etl  exited    0m",
  ]);
  assert.doesNotMatch(await f.run(runLs, "data"), /web/);
  setCreated(3 * 24 * 60);
  assert.match(await f.run(runLs, "web"), /web\/t .* 3d$/m);
});

test("ls shows the status that the hooks wrote", async () => {
  const { state } = sessionFiles(f.home, "web", "t");
  const status = async () => / {2}(\S+(?: \(\w+\))?) {2,}0m$/m.exec(await f.run(runLs))?.[1];
  updateActivity(state, { status: "working", tool: "Bash" });
  assert.equal(await status(), "working (Bash)");
  updateActivity(state, { status: "working", tool: "AskUserQuestion" });
  assert.equal(await status(), "working (Question)");
  updateActivity(state, { status: "waiting", reason: "permission", message: "Bash: ls" });
  assert.equal(await status(), "waiting (permission)");
  updateActivity(state, { status: "done", message: "ok" });
  assert.equal(await status(), "done");
  f.sessions["orc-web"] = [];
  assert.equal(await status(), "exited");
});

test("ls without sessions, with a bad domain and with a broken state file", async () => {
  f.addDomain("data", { app: f.repo });
  assert.equal(await f.run(runLs, "data"), "no sessions");
  await assert.rejects(f.run(runLs, "nope"), /unknown domain "nope"/);
  writeFileSync(join(f.home, "web/state/bad.json"), "{");
  await assert.rejects(f.run(runLs), /cannot read the state file .*bad\.json/);
});

test("attach gives the terminal to the exact session", async () => {
  await f.run(runAttach, "web/t");
  await f.run(runAttach, "t");
  const call = { args: ["attach-session", "-t", "=t"], options: { interactive: true } };
  assert.deepEqual(f.calls, [call, call]);
});

test("attach refuses unknown, ambiguous and exited sessions", async () => {
  await assert.rejects(f.run(runAttach), /expected one <session>/);
  await assert.rejects(f.run(runAttach, "x"), /no session "x"/);
  await assert.rejects(f.run(runAttach, "nope/t"), /unknown domain "nope"/);
  f.addDomain("data", { app: f.repo });
  await f.run(runNew, "data", "t");
  await assert.rejects(f.run(runAttach, "t"), /"t" is ambiguous: web\/t, data\/t/);
  f.sessions["orc-web"] = [];
  await assert.rejects(f.run(runAttach, "web/t"), /web\/t has exited \(continue it with "orc resume web\/t"/);
});

test("rm removes the session, worktree, state and merged branch", async () => {
  assert.equal(await f.run(runRm, "web/t"), "removed web/t (branch orc/web/t deleted)");
  assert.deepEqual(f.calls.map((call) => call.args), [["kill-session", "-t", "=t"]]);
  assertRemoved();
  assert.ok(!hasBranch());
  await f.run(runNew, "web", "t"); // The name is free again.
});

test("rm works after claude exited", async () => {
  f.sessions["orc-web"] = [];
  await f.run(runRm, "t");
  assert.deepEqual(f.calls, []);
  assertRemoved();
});

test("rm keeps an unmerged branch and warns", async () => {
  f.commit(f.worktree("t"), "work");
  const output = await f.run(runRm, "t");
  assert.match(output, /^warning: kept branch orc\/web\/t: 1 commit\(s\) are not in main$/m);
  assertRemoved();
  assert.equal(f.git(f.repo, "show", "orc/web/t:file.txt"), "work");
});

test("rm deletes the branch after a merge into main or origin/main", async () => {
  f.commit(f.worktree("t"), "work");
  f.git(f.repo, "update-ref", "refs/remotes/origin/main", "orc/web/t");
  assert.match(await f.run(runRm, "t"), /deleted/);
  assert.ok(!hasBranch());
});

test("rm --keep-branch keeps a merged branch without a warning", async () => {
  assert.equal(await f.run(runRm, "t", "--keep-branch"), "removed web/t (branch orc/web/t kept)");
  assertRemoved();
  assert.ok(hasBranch());
});

test("rm refuses to lose uncommitted files and changes nothing", async () => {
  writeFileSync(join(f.worktree("t"), "new.txt"), "");
  await assert.rejects(f.run(runRm, "t"), /web\/t has uncommitted changes in .*worktrees\/t\/app/);
  assertUntouched();
});

test("rm refuses to lose commits of a detached HEAD", async () => {
  f.git(f.worktree("t"), "checkout", "-q", "--detach");
  f.commit(f.worktree("t"), "lost");
  await assert.rejects(f.run(runRm, "t"), /commits that are on no branch/);
  assertUntouched();
});

test("rm stops if claude writes a file during the kill, and can run again", async () => {
  const late = join(f.worktree("t"), "late.txt");
  f.intercept = () => void writeFileSync(late, "");
  await assert.rejects(f.run(runRm, "t"), /^Error: stopped web\/t, but removed nothing: it has uncommitted changes in .*"orc resume web\/t"/);
  assert.ok(existsSync(late));
  assert.match(await f.run(runLs), / exited /);
  rmSync(late);
  await f.run(runRm, "t");
  assertRemoved();
});

test("rm works if the user already deleted the worktree and the branch", async () => {
  rmSync(join(f.home, "web/worktrees/t"), { recursive: true });
  f.git(f.repo, "worktree", "prune");
  f.git(f.repo, "branch", "-D", "orc/web/t");
  assert.match(await f.run(runRm, "t"), /already gone/);
  assertRemoved();
});

test("rm works if only the worktree directory is gone", async () => {
  rmSync(join(f.home, "web/worktrees/t"), { recursive: true });
  await f.run(runRm, "t");
  assertRemoved();
});

test("rm keeps other files next to the worktree", async () => {
  const notes = join(f.home, "web/worktrees/t/notes.md");
  writeFileSync(notes, "mine");
  await f.run(runRm, "t");
  assert.ok(existsSync(notes));
});

test("a session of one domain cannot see or change another domain", async () => {
  f.addDomain("data", { app: f.repo });
  f.callerDomain = "data";
  const denied = /this session belongs to the domain "data" and cannot act on "web"/;
  await assert.rejects(f.run(runRm, "web/t"), denied);
  await assert.rejects(f.run(runAttach, "web/t"), denied);
  await assert.rejects(f.run(runNew, "web", "t2"), denied);
  await assert.rejects(f.run(runLs, "web"), denied);
  await assert.rejects(f.run(runRm, "t"), /no session "t"/);
  assert.equal(await f.run(runLs), "no sessions");
  assertUntouched();
  f.callerDomain = "web";
  await f.run(runRm, "web/t");
  assertRemoved();
});

test("rm refuses a session that orc did not create", async () => {
  f.sessions["orc-web"]?.push("lead");
  await assert.rejects(f.run(runRm, "web/lead"), /no state file/);
  assert.deepEqual(f.calls, []);
});
