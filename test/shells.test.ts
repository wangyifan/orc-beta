import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test as run } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runGc } from "../src/gc.ts";
import { runHook } from "../src/hook.ts";
import { runNew } from "../src/new.ts";
import { isRunning } from "../src/process.ts";
import { runRm } from "../src/sessions.ts";
import { readProcess, send, WorkerShells } from "../src/shells.ts";
import { readState, sessionFiles, type WorkerState, writeState } from "../src/state.ts";
import { workerIdentity } from "../src/transcript.ts";
import { Fixture } from "./fixture.ts";

// Real processes, because the proof comes from /proc.
const test = (name: string, body: () => Promise<void>) => run(name, { skip: process.platform !== "linux" }, body);

let f: Fixture;
const CONVERSATIONS: Record<string, string> = { t: randomUUID(), other: randomUUID() };

beforeEach(async () => {
  hurry("nameOthers", 1_000);
  f = new Fixture();
  for (const name of ["t", "other"]) {
    await f.run(runNew, "web", name);
    const env = { ...marks(name), CLAUDE_PID: "1" };
    const path = join(f.claudeConfig, "projects", f.worktree(name).replace(/[^a-zA-Z0-9]/g, "-"), `${CONVERSATIONS[name]}.jsonl`);
    runHook("SessionStart", () => JSON.stringify({ transcript_path: path, source: "startup" }), env);
  }
});

afterEach(() => {
  mock.restoreAll();
  for (const pid of ofTest()) process.kill(pid, "SIGKILL");
  f.dispose();
});

const marks = (name: string) => ({ ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: name });

/**
 * Shortens the time that this step of orc waits for a process, by at most `ms`: the clock is 500 ms later at each look after the first one.
 * The pause between two looks stays real, so orc still looks several times.
 */
function hurry(step: "stop" | "nameOthers", ms: number): void {
  const { now } = Date;
  const original = WorkerShells.prototype[step] as () => Promise<unknown>;
  mock.method(WorkerShells.prototype, step, function (this: WorkerShells) {
    let ahead = -500;
    mock.method(Date, "now", () => now() + (ahead = Math.min(ms, ahead + 500)));
    return original.call(this);
  });
}

/** The processes with the home of this test, except the ones that have ended. */
function ofTest(text?: string): number[] {
  return readdirSync("/proc").map(Number).filter((pid) => {
    try {
      // The command line first, because `until` looks at all processes of the computer again and again.
      return pid > 0 && (text === undefined || command(pid) === text) && pid !== process.pid && readProcess(pid) && readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`ORC_HOME=${f.home}`);
    } catch {
      return false;
    }
  });
}

async function until(condition: () => boolean): Promise<void> {
  // Only one look counts: a short program of a loop can be gone at the next one.
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await sleep(20);
  }
  assert.fail("it did not happen in time");
}

const command = (pid: number) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ").trim();
  } catch {
    return "";
  }
};
const find = (text: string) => ofTest(text);

/** Starts a program in its own session. Its parent ends at once, as after a move to the background. */
function startOrphan(name: string, words: string[], conversation = CONVERSATIONS[name]!): number {
  const tasks = join(f.root, "tmp", conversation, "tasks");
  mkdirSync(tasks, { recursive: true });
  const launcher = 'output=$1; shift; setsid "$@" > "$output" 2>&1 < /dev/null & echo $!';
  const { stdout } = spawnSync("sh", ["-c", launcher, "sh", join(tasks, `${randomUUID().slice(0, 8)}.output`), ...words], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...marks(name) },
    cwd: f.worktree(name),
  });
  return Number(stdout);
}

/** The command line of Claude Code 2.1.358, without its functions. */
function wrap(text: string): string[] {
  const quoted = text.replaceAll("'", `'"'"'`);
  return ["bash", "-c", `source /nowhere/shell-snapshots/snapshot-bash-abc.sh 2>/dev/null || true && eval '${quoted}' < /dev/null && pwd -P >| /dev/null`];
}

/** Starts a background shell of a worker, and waits until its last program runs. */
async function startShell(name: string, text: string, last: string, conversation?: string): Promise<number> {
  const before = find(last).length;
  const pid = startOrphan(name, wrap(text), conversation);
  await until(() => find(last).length > before);
  return pid;
}

test("rm stops a background shell with its children, and not the same command of another worker", async () => {
  const shell = await startShell("t", "sh -c 'sleep 501; echo x'", "sleep 501");
  const other = await startShell("other", "sh -c 'sleep 501; echo x'", "sleep 501");
  assert.equal(await f.run(runRm, "t"), `stopped the background shell ${shell} of web/t (sh …)\nremoved web/t (branch orc/web/t deleted)`);
  assert.deepEqual([isRunning(shell), isRunning(other), find("sleep 501").length], [false, true, 1]);
});

test("a shell of a conversation that is not the worker is left alone, also with the same variables", async () => {
  // The shared daemon of Claude Code can have the variables of this worker, and gives them to a session of the user.
  const shell = await startShell("t", "sleep 502", "sleep 502", randomUUID());
  const output = await f.run(runRm, "t");
  assert.match(output, new RegExp(`^warning: left process ${shell} alone \\(sleep 502\\).*"kill ${shell}"\nremoved web/t`));
  assert.ok(isRunning(shell));
});

/** Starts a shell below a process with the name of Claude Code. Returns both. */
async function startBelowClaude(last: string, conversation?: string): Promise<[claude: number, shell: number]> {
  const words = wrap(last).map((word) => `'${word.replaceAll("'", `'"'"'`)}'`).join(" ");
  const claude = startOrphan("t", ["bash", "-c", `exec -a 'claude daemon' bash -c 'setsid "$@" & wait; :' sh ${words}`], conversation);
  await until(() => find(last).length === 1);
  return [claude, readProcess(find(last)[0]!)!.session];
}

test("the daemon of Claude Code and the shells of its other sessions are neither stopped nor named", async () => {
  const pids = await startBelowClaude("sleep 503", randomUUID());
  assert.equal(await f.run(runRm, "t"), "removed web/t (branch orc/web/t deleted)");
  assert.deepEqual(pids.map(isRunning), [true, true]);
});

test("a shell of the worker is left alone if Claude Code still runs above it", async () => {
  const [claude, shell] = await startBelowClaude("sleep 503");
  assert.match(await f.run(runRm, "t"), new RegExp(`^warning: left process ${shell} alone \\(sleep 503\\)[^\n]*\nremoved web/t`));
  assert.deepEqual([claude, shell].map(isRunning), [true, true]);
});

test("a process that left the shell stays, and orc names it", async () => {
  const shell = await startShell("t", "nohup sleep 504 & setsid sh -c 'sleep 505; :' & (sleep 506 &) ; sleep 507", "sleep 505");
  await until(() => ["sleep 504", "sleep 506", "sleep 507"].every((text) => find(text).length === 1));
  const output = await f.run(runRm, "t");
  const [nohup, group, orphan] = [find("sleep 504")[0], find("sh -c sleep 505; :")[0], find("sleep 506")[0]];
  assert.deepEqual(find("sleep 507"), []);
  assert.match(output, new RegExp(`^stopped the background shell ${shell} of web/t`));
  assert.deepEqual([...output.matchAll(/left process (\d+)/g)].map(([, pid]) => Number(pid)).sort(), [nohup, group, orphan].sort());
  assert.match(output, /\nremoved web\/t/);
  assert.equal(find("sleep 505").length, 1);
});

test("a shell that ignores SIGTERM gets SIGKILL", async () => {
  // Only the time until SIGKILL. After it, the processes still have the full second.
  hurry("stop", 3_000);
  const shell = await startShell("t", "trap '' TERM; sleep 508; sleep 509", "sleep 508");
  assert.match(await f.run(runRm, "t"), new RegExp(`^stopped the background shell ${shell} of web/t \\(trap …\\) with SIGKILL\nremoved`));
  assert.deepEqual([find("sleep 508"), find("sleep 509")], [[], []]);
});

test("a child goes also if Claude Code has ended only its shell", async () => {
  const shell = await startShell("t", "sleep 510; :", "sleep 510");
  f.intercept = (name) => {
    if (name === "kill-session") process.kill(shell, "SIGKILL");
    return undefined;
  };
  assert.match(await f.run(runRm, "t"), /^stopped the background shell/);
  assert.deepEqual(find("sleep 510"), []);
});

test("a number that belongs to a new process now gets no signal", async () => {
  const pid = startOrphan("other", ["sleep", "511"]);
  await until(() => find("sleep 511").length === 1);
  const now = readProcess(pid)!;
  send({ ...now, start: now.start - 1 }, "SIGKILL");
  send({ ...now, session: now.session - 1 }, "SIGKILL");

  const old = { ...now, start: now.start - 1 };
  const lines: string[] = [];
  const add = (line: string) => void lines.push(line);
  const { state } = sessionFiles(f.home, "web", "t");
  const shells = new WorkerShells({ print: add, warn: add }, workerIdentity(f.home, "t", readState(state) as WorkerState), marks("t"));
  shells["shells"].push({ leader: old, command: "sleep", tree: new Map([[pid, old]]) });
  assert.deepEqual([shells.running(), await shells.stop()], [[], false]);
  await shells.nameOthers();
  assert.deepEqual([lines, isRunning(pid)], [[], true]);

  send(now, "SIGTERM");
  await until(() => readProcess(pid) === undefined);
});

test("a refused rm stops no shell", async () => {
  const shell = await startShell("t", "sleep 512; :", "sleep 512");
  const file = join(f.worktree("t"), "new.txt");
  writeFileSync(file, "");
  await assert.rejects(f.run(runRm, "t"), /has uncommitted changes/);
  spawnSync("rm", [file]);

  const script = readFileSync(f.claude, "utf8");
  writeFileSync(f.claude, script.replace("exec /bin/rm", "exit 1; :"));
  f.addAgent(CONVERSATIONS.t!, { pid: 1, cwd: f.worktree("t") });
  await assert.rejects(f.run(runRm, "t"), /removed nothing/);

  // The worker itself writes something at its end.
  writeFileSync(f.claude, script.replace("exec /bin/rm", `: > "${file}"; exec /bin/rm`));
  f.addAgent(CONVERSATIONS.t!, { pid: undefined, cwd: f.worktree("t") });
  await assert.rejects(f.run(runRm, "t"), new RegExp(`stopped web/t, but removed nothing: .*Its background shells still run: ${shell}$`));
  assert.ok(isRunning(shell));
});

test("rm keeps what a shell writes until its end", async () => {
  const shell = await startShell("t", "trap 'echo x > late.txt; exit' TERM; while :; do sleep 0.1; done", "sleep 0.1");
  await assert.rejects(f.run(runRm, "t"), /stopped web\/t, but removed nothing: it has uncommitted changes/);
  assert.deepEqual([isRunning(shell), existsSync(join(f.worktree("t"), "late.txt"))], [false, true]);
  assert.equal((readState(sessionFiles(f.home, "web", "t").state) as WorkerState).status, "exited");
});

test("gc stops the shells of an old worker, and not those of a worker that it keeps", async () => {
  const shells: number[] = [];
  for (const name of ["t", "other"]) {
    shells.push(await startShell(name, "sleep 513; :", "sleep 513"));
    const { state } = sessionFiles(f.home, "web", name);
    writeState(state, { ...readState(state), status: "done", changed: new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString() });
  }
  appendFileSync(join(f.worktree("other"), "file.txt"), "work");
  await f.run(runGc, "--dry-run");
  assert.deepEqual(shells.map(isRunning), [true, true]);
  assert.match(await f.run(runGc), new RegExp(`stopped the background shell ${shells[0]} of web/t \\(sleep …\\)`));
  assert.deepEqual(shells.map(isRunning), [false, true]);
});

test("the short command has no options, values or addresses", async () => {
  for (const [text, short] of [
    ["TOKEN=hunter2 sleep 514", "bash …"],
    ["sleep 514 && echo hunter2", "sleep 514 …"],
    ["/bin/sh -c 'sleep 514; : hunter2'", "sh …"],
    ["sleep 514", "sleep 514"],
  ] as const) {
    const shell = await startShell("other", text, "sleep 514");
    const lines: string[] = [];
    const add = (line: string) => void lines.push(line);
    const { state } = sessionFiles(f.home, "web", "other");
    await new WorkerShells({ print: add, warn: add }, workerIdentity(f.home, "other", readState(state) as WorkerState), marks("other")).stop();
    assert.deepEqual(lines, [`stopped the background shell ${shell} of web/other (${short})`]);
  }
});
