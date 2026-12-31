import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { Context } from "./commands.ts";
import { loadConfig } from "./config.ts";
import { OrcError, UsageError } from "./errors.ts";
import { readControl, releaseControl, takeControl } from "./control.ts";
import { DAEMON_LOCK } from "./daemon-status.ts";
import { rotateLog } from "./files.ts";
import { hookLog } from "./hook.ts";
import { tryLock } from "./lock.ts";
import { isMac, rotateServiceLogs } from "./macos.ts";
import { formatMessages, readMessages, removeMessage, tellLead } from "./mailbox.ts";
import { launchWorker } from "./new.ts";
import { sendPing } from "./notify.ts";
import { asksUser, readPresent, readPresents } from "./present.ts";
import { claimWorkers } from "./queue.ts";
import { recoverSessions } from "./recovery.ts";
import { lockInput, sendText, StuckTextError } from "./send.ts";
import { listSessions } from "./sessions.ts";
import { LEAD, readStates, type SessionState } from "./state.ts";
import { removeOldUploads } from "./uploads.ts";
import { Heard } from "./web/heard.ts";

const TICK_MS = 1_000;
const SEND_TIMEOUT_MS = 3_000;
/** Each check costs one tmux call per domain. */
const CHECK_TICKS = 10;
const MAX_LOG_BYTES = 1024 * 1024;
const CONTROL_CHECK_MS = 60_000;
const CONTROL_TIMEOUT_MS = 10 * 60_000;

/** orc daemon */
export async function runDaemon(args: string[], context: Context): Promise<void> {
  if (parseArgs({ args, allowPositionals: true }).positionals.length > 0) throw new UsageError("expected no arguments");
  const { home, scope } = context.config;
  if (scope !== undefined) throw new OrcError("only the user can start the daemon");
  const unlock = await tryLock(home, DAEMON_LOCK);
  if (!unlock) throw new OrcError("the daemon already runs");

  let stopped = false;
  const stop = () => (stopped = true);
  process.once("SIGINT", stop).once("SIGTERM", stop);
  const print = (line: string) => context.print(`${new Date().toISOString()} ${line}`);
  print("daemon started");
  const heard = new Heard();
  let lastError = "";
  for (let count = 0; !stopped; count++) {
    try {
      // The files are the only state, so a change of the config needs no restart.
      const present = { ...context, config: loadConfig(home), print };
      if (count % CHECK_TICKS === 0) await check(present);
      await tick(present, heard);
      lastError = "";
    } catch (error) {
      // A problem can stay for hours. Print it one time.
      const { message } = error as Error;
      if (message !== lastError) print(`error: ${message}`);
      lastError = message;
    }
    await sleep(TICK_MS);
  }
  print("daemon stopped");
  await unlock();
}

/** Looks for sessions that are gone, and for old files. The first check after a reboot brings back the leads. */
export async function check(context: Context): Promise<void> {
  const { home, domains } = context.config;
  rotateLog(hookLog(home), MAX_LOG_BYTES);
  if (isMac) rotateServiceLogs(home);
  await forAll(
    Object.keys(domains).map(async (domain) => {
      const removed = removeOldUploads(home, domain);
      if (removed > 0) context.print(`removed ${removed} old file(s) of ${domain}/${LEAD}`);
      await recoverSessions(context, domain);
    }),
  );
}

/** Does all work that is due now. `heard` has the questions that the user knows. */
export async function tick(context: Context, heard = new Heard()): Promise<void> {
  const domains = Object.keys(context.config.domains);
  // Loaded on demand, because it needs a package that no other command needs.
  const { keepPictures } = await import("./pictures.ts");
  await forAll([
    startQueued(context, domains),
    ...domains.map(async (domain) => {
      await releaseIdle(context, domain);
      await deliverMessages(context, domain);
    }),
    ...domains.map((domain) => pingQuestions(context, domain, heard)),
    ...domains.map(async (domain) => keepPictures(context.config.home, domain, context.env)),
  ]);
}

/** Waits for all of them, also after an error. Two ticks at the same time could deliver a message twice. */
async function forAll(work: Promise<void>[]): Promise<void> {
  const results = await Promise.allSettled(work);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

async function startQueued(context: Context, domains: string[]): Promise<void> {
  const { config, print } = context;
  const states = domains.flatMap((domain) => [...readStates(config.home, domain).values()]);
  if (!states.some(({ status }) => status === "queued")) return;
  for (const worker of await claimWorkers(context)) {
    const { domain } = worker.state;
    const label = `${domain}/${worker.name}`;
    try {
      await launchWorker(context, worker);
      print(`started ${label} from the queue`);
    } catch (error) {
      const { message } = error as Error;
      print(`error: cannot start ${label}: ${message}`);
      tellLead(config.home, domain, { subject: `${label} did not start and is not in the queue any more`, body: message });
    }
  }
}

/** Gives a worker back to its lead if the user forgot to release it. */
async function releaseIdle({ config, tmux, print }: Context, domain: string): Promise<void> {
  for (const session of readStates(config.home, domain).keys()) {
    const control = readControl(config.home, domain, session);
    const idle = control ? Date.now() - control.seen : 0;
    if (idle < CONTROL_CHECK_MS) continue;
    const running = (await tmux.listSessions(domain)).includes(session);
    // An open web terminal is only a look. Its keys renew the control.
    if (running && (await tmux.isAttached(domain, session))) {
      takeControl(config.home, domain, session);
    } else if (idle >= CONTROL_TIMEOUT_MS) {
      releaseControl(config.home, domain, session);
      print(`released ${domain}/${session} to its lead, because the user was away`);
    }
  }
}

/** The hooks send the pings for what they see. This is for a question that only the screen shows. A restart of the daemon repeats the ping. */
async function pingQuestions(context: Context, domain: string, heard: Heard): Promise<void> {
  const config = context.config.domains[domain];
  const slack = config?.slack;
  if (!slack) return;
  const sessions = await listSessions(context, [domain]);
  for (const [i, present] of (await readPresents(context, sessions)).entries()) {
    const name = sessions[i]!.name;
    const label = `${domain}/${name}`;
    const { changed, dialog } = present;
    if (!asksUser(present)) heard.rest(label);
    else if (heard.isNew(label, { changed, topic: dialog?.topic }) && changed === undefined) {
      try {
        await sendPing(context, config, name, slack, present);
        context.print(`sent a ping, because ${label} asks a question`);
      } catch (error) {
        context.print(`error: ping about ${label}: ${(error as Error).message}`);
      }
    }
  }
}

async function deliverMessages(context: Context, domain: string): Promise<void> {
  const { config, tmux, print } = context;
  for (const [session, state] of readStates(config.home, domain)) {
    const messages = readMessages(config.home, domain, session);
    if (messages.every(({ quiet }) => quiet) || !isIdle(state)) continue;
    if (readControl(config.home, domain, session)) continue;
    if (!(await tmux.listSessions(domain)).includes(session)) continue;
    if (asksUser(await readPresent(context, { domain, name: session, running: true, state }))) continue;
    try {
      await lockInput(config.home, domain, session, () => sendText(tmux, domain, session, formatMessages(messages), SEND_TIMEOUT_MS));
    } catch (error) {
      if (!(error instanceof OrcError)) throw error;
      // Without a delivery the messages stay, for example while the user types in the input box.
      if (!(error instanceof StuckTextError)) continue;
      print(`error: ${error.message}`);
    }
    for (const message of messages) removeMessage(config.home, domain, session, message);
    print(`delivered ${messages.length} message(s) to ${domain}/${session}`);
  }
}

function isIdle({ status, reason }: SessionState): boolean {
  return status === "done" || (status === "waiting" && reason === "idle");
}
