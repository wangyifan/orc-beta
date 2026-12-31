import { writeFileSync } from "node:fs";
import type { Context } from "./commands.ts";
import { withLock } from "./lock.ts";
import { createState, readStates, removeState, type SessionState, sessionFiles, type WorkerState, writeState } from "./state.ts";
import { mayStillRun, workerIdentity } from "./transcript.ts";

/** A session that is not launched after this time was lost, for example in a crash. */
const LAUNCH_TIMEOUT_MS = 60_000;

const LOCK = "queue";

/** A queued worker is a state file with the status "queued". It has no worktree and no session yet. */
export interface QueuedWorker {
  name: string;
  state: WorkerState;
}

/** Adds a worker with a new name to the queue. */
export async function enqueue(home: string, { name, state }: QueuedWorker, prompt: string | undefined): Promise<void> {
  // With the lock, the daemon cannot start the worker before its prompt is there.
  await withLock(home, LOCK, async () => {
    const files = sessionFiles(home, state.domain, name);
    createState(files.state, state);
    if (prompt !== undefined) writeFileSync(files.prompt, prompt);
  });
}

/**
 * Takes the workers from the queue that can start now, oldest first, and marks them as "starting".
 * With `only`, it takes at most that worker. An older worker that can start still keeps its slot.
 */
export function claimWorkers({ config, tmux }: Pick<Context, "config" | "tmux">, only?: string): Promise<QueuedWorker[]> {
  // Two orc processes must not give the same slot away.
  return withLock(config.home, LOCK, async () => {
    const domains = Object.values(config.allDomains);
    const queue: QueuedWorker[] = [];
    const free = new Map<string, number>();
    let totalFree = config.maxWorkers;
    for (const { name: domain, maxWorkers } of domains) {
      const states = [...readStates(config.home, domain)];
      const running = states.some(([, state]) => takesSlot(state)) ? await tmux.listSessions(domain) : [];
      // A worker in the background of Claude Code has no tmux session until the daemon opens it again.
      const runs = (name: string, state: WorkerState) => running.includes(name) || isLaunching(state) || mayStillRun(workerIdentity(config.home, name, state));
      const taken = states.filter(([name, state]) => takesSlot(state) && runs(name, state));
      free.set(domain, maxWorkers - taken.length);
      totalFree -= taken.length;
      for (const [name, state] of states) if (state.role === "worker" && state.status === "queued") queue.push({ name, state });
    }

    const claimed: QueuedWorker[] = [];
    for (const worker of queue.sort((a, b) => a.state.created.localeCompare(b.state.created))) {
      const { name, state } = worker;
      const domainFree = free.get(state.domain) ?? 0;
      if (totalFree <= 0 || domainFree <= 0) continue;
      free.set(state.domain, domainFree - 1);
      totalFree--;
      if (only !== undefined && only !== `${state.domain}/${name}`) continue;
      worker.state = { ...state, status: "starting", changed: new Date().toISOString() };
      writeState(sessionFiles(config.home, state.domain, name).state, worker.state);
      claimed.push(worker);
    }
    return claimed;
  });
}

/** Removes a worker from the queue. Returns false if it started in the meantime. */
export function cancelQueued(home: string, domain: string, name: string): Promise<boolean> {
  return withLock(home, LOCK, async () => {
    if (readStates(home, domain).get(name)?.status !== "queued") return false;
    removeState(home, domain, name);
    return true;
  });
}

// The limit protects the rate limit of the subscription. A worker that is done uses nothing.
function takesSlot(state: SessionState): state is WorkerState {
  const { role, status } = state;
  return role === "worker" && status !== "queued" && status !== "done" && status !== "exited";
}

/** True while a worker or a lead has a state file, but maybe no tmux session yet. */
export function isLaunching({ status, changed }: SessionState): boolean {
  return status === "starting" && Date.now() - Date.parse(changed) < LAUNCH_TIMEOUT_MS;
}
