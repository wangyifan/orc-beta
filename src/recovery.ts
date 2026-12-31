import { findPresent, openWorker } from "./background.ts";
import type { Context } from "./commands.ts";
import { hasLead, putMessage, tellLead } from "./mailbox.ts";
import { launchLead } from "./lead.ts";
import { runNotify } from "./notify.ts";
import { isLaunching } from "./queue.ts";
import { lockSessions } from "./sessions.ts";
import { LEAD, readStates, resultOf, sessionFiles, type SessionState, updateActivity, type WorkerState } from "./state.ts";
import { mayStillRun, workerIdentity } from "./transcript.ts";

/** A session that ends directly after each start must not start in a loop. */
const RETRY_MS = 60_000;

/**
 * Finds the sessions that ended without a word: after a crash, a kill or a reboot. Claude Code runs no
 * hook then, or one with the reason "other". Leads start again, and the leads hear about their workers. A session that
 * only went to the background of Claude Code gets its terminal back.
 */
export async function recoverSessions(context: Context, domain: string): Promise<void> {
  const { home } = context.config;
  // The lock keeps `orc rm` and `orc lead stop` from looking like a crash.
  await lockSessions(home, domain, async () => {
    const states = readStates(home, domain);
    if (states.size === 0) return;
    const running = await context.tmux.listSessions(domain);
    for (const [name, state] of states) {
      if (running.includes(name) || state.status === "queued" || state.status === "exited" || isLaunching(state)) continue;
      if (state.role === "lead") await restartLead(context, domain, state);
      else await recoverWorker(context, domain, name, state);
    }
  });
}

async function restartLead(context: Context, domain: string, state: SessionState): Promise<void> {
  const { created, status, reason } = state;
  const { config, print } = context;
  if (Date.now() - Date.parse(created) < RETRY_MS) return;
  const label = `${domain}/${LEAD}`;
  try {
    const launch = await launchLead(context, domain, resultOf(state));
    if (launch === "attached") {
      print(`opened ${label} again, because it runs in the background of Claude Code`);
      return;
    }
    print(`started ${label} again, because its session was gone`);
    const wasBusy = status === "working" || (status === "waiting" && reason !== "idle");
    if (launch !== "resumed" || !wasBusy) return;
    putMessage(config.home, domain, LEAD, {
      from: "orc",
      subject: "your session ended in the middle of a turn, and orc started it again",
      body: "The cause was a crash, a kill or a reboot. Look at `orc ls`, check what your last step did, and go on with your work.",
    });
  } catch (error) {
    // The state file stays, so the next try comes after RETRY_MS.
    print(`error: cannot start ${label} again: ${(error as Error).message}`);
  }
}

async function recoverWorker(context: Context, domain: string, name: string, state: WorkerState): Promise<void> {
  const { config, print } = context;
  const { status, opened } = state;
  const identity = workerIdentity(config.home, name, state);
  // A worker that is done can stay without a terminal for days, so do not ask Claude Code each time.
  if (status === "done" && !mayStillRun(identity)) return;
  if (opened !== undefined && Date.now() - Date.parse(opened) < RETRY_MS) return;
  const background = await findPresent(context, identity);
  if (!background) {
    if (status !== "done") await reportLoss(context, domain, name);
    return;
  }
  try {
    await openWorker(context, state, name, background);
    print(`opened ${identity.label} again, because it runs in the background of Claude Code`);
  } catch (error) {
    print(`error: cannot open ${identity.label} again: ${(error as Error).message}`);
  }
}

async function reportLoss(context: Context, domain: string, name: string): Promise<void> {
  const { config, print } = context;
  const label = `${domain}/${name}`;
  const file = sessionFiles(config.home, domain, name).state;
  const state = updateActivity(file, { status: "exited", message: "It ended before it was done: a crash, a kill or a reboot." });
  print(`${label} ended before it was done`);
  tellLead(config.home, domain, {
    subject: `${label} ended before it was done`,
    body: `The cause was a crash, a kill or a reboot. The worktree and the conversation are still there.
Continue the work with: orc resume ${label} "<what to do next>"
Or remove the worker with: orc rm ${label}`,
  });
  if (!state || hasLead(config.home, domain)) return;
  // Without a lead, only the user can act.
  await runNotify([label, "--changed", state.changed], { ...context, print: () => {} }).catch((error: Error) => print(`error: ${error.message}`));
}
