import { realpathSync } from "node:fs";
import { sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Context } from "./commands.ts";
import { OrcError } from "./errors.ts";
import { attachClaude, findProgram } from "./launch.ts";
import { isRunning, runProcess } from "./process.ts";
import { type Activity, readState, sessionFiles, type SessionState, type WorkerState, writeState } from "./state.ts";
import { withoutClaudeSession } from "./tmux.ts";
import { type Identity, isOwnConversation } from "./transcript.ts";

/**
 * Claude Code can move a conversation out of its terminal, for example with /background or the left arrow. It then runs
 * in a process of Claude Code that all sessions of the user share. This module uses only the public commands for it.
 */

/** `claude agents` takes 0.06 s, and `claude stop` 0.4 s. */
const TIMEOUT_MS = 5_000;
/** `claude stop` and `claude attach` also take other words, such as a part of a name. */
const SHORT_ID = /^[0-9a-f]{8}$/;

export interface BackgroundSession {
  /** For `claude stop` and `claude attach`. It stays the same after /clear, but the id of the conversation does not. */
  id: string;
  conversation: string;
  /** Absent if the process was killed. Claude Code still lists the session, but it does not refuse to continue the conversation. */
  pid: number | undefined;
  directory: string;
  name: string;
  status: string | undefined;
}

export interface BackgroundSessions {
  /** The sessions that are this lead or worker for sure: its present conversation, and older ones. */
  own: BackgroundSession[];
  /** Other sessions that run in its directory. For a worker, also below it. The worktrees of the workers are below the lead. */
  others: BackgroundSession[];
}

/** Finds the conversations of a lead or a worker that run in the background. Throws if Claude Code does not tell it. */
export async function findInBackground(env: NodeJS.ProcessEnv, identity: Identity): Promise<BackgroundSessions> {
  const sessions = await listSessions(env);
  const own = sessions.filter(({ conversation, pid }) => isOwnConversation(identity, conversation, pid));
  const isHere = ({ directory }: BackgroundSession) => isInside(directory, identity.directory, identity.role === "worker");
  return { own, others: sessions.filter((session) => session.pid !== undefined && !own.includes(session) && isHere(session)) };
}

/** Returns the present conversation if it runs in the background. Claude Code refuses to start it a second time. */
export async function findPresent({ env, warn }: Pick<Context, "env" | "warn">, identity: Identity): Promise<BackgroundSession | undefined> {
  const { label, present } = identity;
  if (present === undefined) return undefined;
  try {
    return (await findInBackground(env, identity)).own.find(({ conversation, pid }) => conversation === present && pid !== undefined);
  } catch (error) {
    warn(`orc cannot see if ${label} runs in the background of Claude Code: ${(error as Error).message}`);
    return undefined;
  }
}

/**
 * Opens a session that runs in the background in a new tmux session. orc does not stop it first, because that ends its
 * turn and the tools that run. The hooks go on there, so the state stays.
 */
export async function openInTerminal(context: Context, name: string, old: SessionState, background: BackgroundSession): Promise<void> {
  const isCurrent = ["working", "waiting", "done"].includes(old.status);
  const unknown = { reason: undefined, tool: undefined, message: undefined, changed: new Date().toISOString() };
  const state = isCurrent ? old : { ...old, ...unknown, ...backgroundActivity(background) };
  writeState(sessionFiles(context.config.home, old.domain, name).state, state);
  await attachClaude(context, state, name, background.id);
}

export async function openWorker(context: Context, { domain }: WorkerState, name: string, background: BackgroundSession): Promise<void> {
  // Read it again, because a hook could have changed it since the search.
  const state = readState(sessionFiles(context.config.home, domain, name).state) as WorkerState;
  await openInTerminal(context, name, { ...state, opened: new Date().toISOString() }, background);
}

/**
 * Stops the conversations of a lead in the background. They stay on disk. Returns also the ones that still run. Leaves
 * all other sessions alone, and names those in the directory of the lead.
 */
export async function stopLeadSessions(context: Context, identity: Identity): Promise<Stopped> {
  const { env, warn } = context;
  const { label } = identity;
  let sessions: BackgroundSessions;
  try {
    sessions = await findInBackground(env, identity);
  } catch (error) {
    warn(`orc cannot see if ${label} also runs in the background of Claude Code: ${(error as Error).message}. Look with "claude agents", and stop it with "claude stop <id>"`);
    return { stopped: [], left: [] };
  }
  const { own, others } = sessions;
  for (const { id, name } of others) {
    warn(`left "${name}" (${id}) alone: it runs in the directory of ${label}, but orc does not know it as this lead. To stop it, run "claude stop ${id}"`);
  }
  return stopSessions(context, own);
}

export type Stopped = Record<"stopped" | "left", BackgroundSession[]>;

/** Stops these sessions, and waits for their processes, which can still write files. Returns also the ones that still run. */
export async function stopSessions({ env, print, warn }: Context, own: BackgroundSession[]): Promise<Stopped> {
  const failed: string[] = [];
  for (const { id } of own) {
    const { code, stderr, stdout } = await runClaude(env, ["stop", id]);
    if (code !== 0) failed.push((stderr || stdout).trim());
  }
  const left = own.length === 0 ? [] : await waitForEnd(env, own, failed.length > 0 ? 0 : TIMEOUT_MS);
  const stopped = own.filter((session) => !left.includes(session));
  for (const { id, name } of stopped) print(`stopped "${name}" (${id}) in the background of Claude Code`);
  if (left.length > 0 && failed.length > 0) warn(`claude stop failed: ${failed.join("; ")}`);
  return { stopped, left };
}

/** Returns the sessions that still run after that time. If Claude Code does not tell it, that is all of them. */
async function waitForEnd(env: NodeJS.ProcessEnv, sessions: BackgroundSession[], timeoutMs: number): Promise<BackgroundSession[]> {
  let left = sessions;
  for (const deadline = Date.now() + timeoutMs; ; await sleep(200)) {
    try {
      const running = await listSessions(env);
      left = sessions.filter(({ id, pid }) => running.some((session) => session.id === id && session.pid !== undefined) || (pid !== undefined && isRunning(pid)));
    } catch {
      return left;
    }
    if (left.length === 0 || Date.now() > deadline) return left;
  }
}

export function stopCommands(sessions: BackgroundSession[]): string {
  return sessions.map(({ id }) => `"claude stop ${id}"`).join(" and ");
}

/** The status of a session in the background whose state orc does not know. */
function backgroundActivity({ status }: BackgroundSession): Activity {
  if (status === "busy") return { status: "working" };
  return { status: "waiting", reason: status === "waiting" ? "input" : "idle" };
}

/** Lists the sessions in the background that have not ended. */
async function listSessions(env: NodeJS.ProcessEnv): Promise<BackgroundSession[]> {
  const { code, stdout, stderr } = await runClaude(env, ["agents", "--json"]);
  if (code !== 0) throw new OrcError(`"claude agents --json" failed: ${stderr.trim().split("\n")[0]}`);
  let list: unknown;
  try {
    list = JSON.parse(stdout);
  } catch {
    // An older version opens a page for people instead.
  }
  if (!Array.isArray(list)) throw new OrcError('"claude agents --json" printed no list');
  return list.flatMap(({ kind, id, sessionId, pid, cwd, name, status }) =>
    kind === "background" && SHORT_ID.test(id) && typeof sessionId === "string"
      ? [{ id, conversation: sessionId, pid, directory: String(cwd), name: String(name ?? "no name"), status }]
      : [],
  );
}

function isInside(path: string, directory: string, below: boolean): boolean {
  try {
    const [inner, outer] = [realpathSync(path), realpathSync(directory)];
    return inner === outer || (below && inner.startsWith(`${outer}${sep}`));
  } catch {
    return false; // Somebody deleted it.
  }
}

async function runClaude(env: NodeJS.ProcessEnv, args: string[]) {
  return runProcess(findProgram("claude", env), args, { env: withoutClaudeSession(env), timeoutMs: TIMEOUT_MS });
}
