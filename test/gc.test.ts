import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { runGc } from "../src/gc.ts";
import { runLead } from "../src/lead.ts";
import { runNew } from "../src/new.ts";
import { runLs } from "../src/sessions.ts";
import { readState, sessionFiles, type Status, writeState } from "../src/state.ts";
import { accountScreen } from "./fake-account.ts";
import { FakeTui } from "./fake-tui.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(() => {
  f = new Fixture();
  f.domains.web!.maxWorkers = 9;
  f.maxWorkers = 9;
});

afterEach(() => f.dispose());

async function addWorker(name: string, status: Status, days: number): Promise<void> {
  await f.run(runNew, "web", name);
  const file = sessionFiles(f.home, "web", name).state;
  writeState(file, { ...readState(file), status, changed: new Date(Date.now() - days * 24 * 3600 * 1000).toISOString() });
}

test("removes old finished workers, and keeps work, recent workers and leads", async () => {
  await f.run(runLead, "start", "web");
  await addWorker("old", "done", 8);
  await addWorker("ended", "exited", 8);
  f.sessions["orc-web"]?.splice(f.sessions["orc-web"].indexOf("ended"), 1);
  await addWorker("recent", "done", 6);
  await addWorker("busy", "working", 8);
  await addWorker("dirty", "done", 8);
  writeFileSync(join(f.worktree("dirty"), "new.txt"), "x");
  await addWorker("ahead", "done", 8);
  f.commit(f.worktree("ahead"), "work");
  await addWorker("mine", "done", 8);
  writeFileSync(sessionFiles(f.home, "web", "mine").control, '{"spoke":false}');

  const kept = [
    "kept web/ahead: 1 commit(s) of orc/web/ahead are not in the default branch",
    `kept web/dirty: it has uncommitted changes in ${f.worktree("dirty")}`,
  ];
  assert.deepEqual((await f.run(runGc, "--dry-run")).split("\n"), [
    ...kept,
    "would remove web/ended",
    "kept web/mine: the user controls it",
    "would remove web/old",
    "no orphans",
  ]);
  assert.ok(existsSync(f.worktree("old")));
  assert.deepEqual((await f.run(runGc)).split("\n"), [
    ...kept,
    "removed web/ended (branch orc/web/ended deleted)",
    "kept web/mine: the user controls it",
    "removed web/old (branch orc/web/old deleted)",
    "no orphans",
  ]);
  assert.deepEqual(f.sessions["orc-web"], ["lead", "recent", "busy", "dirty", "ahead", "mine"]);
  assert.match(await f.run(runGc, "--days", "5"), /^removed web\/recent/m);
});

test("keeps an old worker that asks the user a question", async () => {
  await addWorker("asks", "done", 8);
  f.tui = Object.assign(new FakeTui(), { dialog: accountScreen() });
  assert.match(await f.run(runGc), /^kept web\/asks: it asks the user a question$/m);
});

test("reports what has no session or no worktree, and removes none of it", async () => {
  await addWorker("lost", "done", 0);
  rmSync(f.worktree("lost"), { recursive: true });
  f.sessions["orc-web"]?.push("manual");
  mkdirSync(join(f.home, "web/worktrees/left/app"), { recursive: true });
  f.git(f.repo, "worktree", "add", "-q", "--detach", f.worktree("deleted"));
  rmSync(join(f.home, "web/worktrees/deleted"), { recursive: true });
  const lines = (await f.run(runGc)).split("\n");
  assert.deepEqual(lines, [
    'orphan: session web/lost has no worktree (remove it with "orc rm web/lost")',
    'orphan: tmux session web/manual has no state file (look at it with "tmux -L orc-web attach -t =manual")',
    `orphan: directory ${join(f.home, "web/worktrees/left")} has no session (check its files, then remove it)`,
    `orphan: git still knows the deleted worktree ${f.worktree("deleted")} (run "git -C ${f.repo} worktree prune")`,
  ]);
  assert.match(await f.run(runLs), /web\/lost/);
});

test("a problem with one worker does not stop the others", async () => {
  await addWorker("a", "done", 8);
  await addWorker("b", "done", 8);
  writeFileSync(join(f.worktree("a"), ".git"), "broken");
  const output = await f.run(runGc);
  assert.match(output, /^warning: cannot remove web\/a: git status failed/m);
  assert.match(output, /^removed web\/b /m);
});

test("rejects bad arguments", async () => {
  await assert.rejects(f.run(runGc, "web"), /expected no arguments/);
  await assert.rejects(f.run(runGc, "--days", "x"), /--days must be a whole number, not "x"/);
});
