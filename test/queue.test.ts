import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { tick } from "../src/daemon.ts";
import { runLead } from "../src/lead.ts";
import { readMessages } from "../src/mailbox.ts";
import { runNew } from "../src/new.ts";
import { claimWorkers } from "../src/queue.ts";
import { runSend } from "../src/send.ts";
import { runAttach, runLs, runRm } from "../src/sessions.ts";
import { readStates, sessionFiles, updateActivity } from "../src/state.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(() => {
  f = new Fixture();
  f.addDomain("data", { app: f.repo });
});

afterEach(() => f.dispose());

function limits(total: number, web: number, data = total): void {
  f.maxWorkers = total;
  f.domains.web!.maxWorkers = web;
  f.domains.data!.maxWorkers = data;
}

const runTick = () => f.run((_, context) => tick(context));
const finish = (name: string, domain = "web") => updateActivity(sessionFiles(f.home, domain, name).state, { status: "done" });
const running = () => f.sessions["orc-web"] ?? [];
const queued = () => [...readStates(f.home, "web")].filter(([, { status }]) => status === "queued").map(([name]) => name);

test("six tasks with a limit of three: three run, three wait, and the queue drains in order", async () => {
  limits(3, 3);
  const outputs = await Promise.all(["a", "b", "c", "d", "e", "g"].map((name) => f.run(runNew, "web", name)));
  assert.equal(outputs.filter((output) => output.startsWith("created")).length, 3);
  assert.match(outputs.find((output) => output.startsWith("queued")) ?? "", /^queued web\/\w \(it starts when.*\nwarning: the daemon/);
  assert.deepEqual([running().length, queued().length], [3, 3]);
  assert.match(await f.run(runLs, "web"), /orc\/web\/\w {2}queued {4}0m$/m);
  assert.equal(await runTick(), "");

  for (let left = 2; left >= 0; left--) {
    const next = queued().sort((x, y) => created(x) - created(y))[0];
    finish(running().at(-1) ?? "");
    assert.match(await runTick(), new RegExp(`^started web/${next} from the queue`));
    assert.equal(queued().length, left);
  }
  assert.equal(running().length, 6);
});

const created = (name: string) => Date.parse(readStates(f.home, "web").get(name)?.created ?? "");

test("a domain has its own limit, and the total counts all domains also for a lead", async () => {
  limits(2, 1);
  await f.run(runNew, "web", "a");
  assert.match(await f.run(runNew, "web", "b"), /^queued/);
  assert.match(await f.run(runNew, "data", "a"), /^created/);
  finish("a");
  f.callerDomain = "web";
  assert.match(await f.run(runNew, "web", "c"), /^queued/, "b is older and gets the slot");
  f.callerDomain = undefined;
  assert.match(await runTick(), /started web\/b/);
  finish("b");
  await f.run(runNew, "data", "b");
  assert.deepEqual(queued(), ["c"]);
});

test("a queued worker keeps its prompt and starts from the default branch of that time", async () => {
  limits(1, 1);
  await f.run(runNew, "web", "a");
  writeFileSync(join(f.root, "p.md"), "do it");
  await f.run(runNew, "web", "b", "--prompt", join(f.root, "p.md"));
  assert.ok(!existsSync(f.worktree("b")));
  f.commit(f.repo, "later");
  finish("a");
  await runTick();
  assert.equal(f.git(f.worktree("b"), "log", "-1", "--format=%s"), "later");
  assert.ok(f.calls.at(-1)?.args.includes(sessionFiles(f.home, "web", "b").prompt));
});

test("a queued worker keeps its model and effort, also if the config changes", async () => {
  limits(1, 1);
  f.domains.web!.worker = { model: "opus", effort: "high" };
  await f.run(runNew, "web", "a");
  await f.run(runNew, "web", "b", "--effort", "max");
  f.domains.web!.worker = { model: "sonnet", effort: "low" };
  finish("a");
  await runTick();
  assert.ok(f.calls.at(-1)?.args.join(" ").includes(" --model opus --effort max --settings "));
});

test("a queued worker can be removed, but not attached or prompted", async () => {
  limits(1, 1);
  await f.run(runNew, "web", "a");
  await f.run(runNew, "web", "b");
  await assert.rejects(f.run(runAttach, "b"), /web\/b is still in the queue/);
  await assert.rejects(f.run(runSend, "b", "x"), /web\/b is still in the queue/);
  assert.equal(await f.run(runRm, "b"), "removed web/b from the queue");
  finish("a");
  assert.equal(await runTick(), "");
  assert.deepEqual(readdirSync(join(f.home, "web/state")).filter((file) => file.startsWith("b")), []);
});

test("a worker that exited or never started frees its slot", async () => {
  limits(1, 1);
  await f.run(runNew, "web", "a");
  updateActivity(sessionFiles(f.home, "web", "a").state, { status: "working" });
  f.sessions["orc-web"] = [];
  assert.match(await f.run(runNew, "web", "b"), /^created/);
});

test("the lead hears if a queued worker cannot start", async () => {
  limits(1, 1);
  await f.run(runLead, "start", "web");
  await f.run(runNew, "web", "a");
  await f.run(runNew, "web", "b");
  f.git(f.repo, "branch", "orc/web/b");
  finish("a");
  assert.match(await runTick(), /error: cannot start web\/b: git worktree failed/);
  assert.match(readMessages(f.home, "web", "lead")[0]?.subject ?? "", /web\/b did not start and is not in the queue/);
  assert.deepEqual([...readStates(f.home, "web").keys()], ["a", "lead"]);
});

test("two processes cannot claim the same worker", async () => {
  limits(1, 1);
  await f.run(runNew, "web", "a");
  await f.run(runNew, "web", "b");
  finish("a");
  const claims: string[][] = [];
  const claim = () => f.run(async (_, context) => void claims.push((await claimWorkers(context)).map(({ name }) => name)));
  await Promise.all([claim(), claim()]);
  assert.deepEqual(claims.sort(), [[], ["b"]]);
});
