import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { WorkerOptions } from "./config.ts";
import { OrcError } from "./errors.ts";
import { replaceFile } from "./files.ts";

/**
 * "queued" is a worker that waits for a free slot.
 * "starting" lasts until the first hook runs, for example while the folder trust dialog is open.
 */
export type Status = "queued" | "starting" | "working" | "waiting" | "done" | "exited";
/** Why a session waits. Only "idle" needs no attention. */
export type Reason = "permission" | "input" | "error" | "idle";

/** The part of the state that the hooks write. */
export interface Activity {
  status: Status;
  reason?: Reason | undefined;
  /** The tool that runs now. */
  tool?: string | undefined;
  /** One line about a wait or a result. */
  message?: string | undefined;
  /**
   * The ids of the background tasks that ran at the end of the last turn: parts of the conversation, such as a shell.
   * Not a session in the background of Claude Code. Absent if there are none, or if a hook of an older version wrote the
   * state. A task can have ended since then, see runningTasks().
   */
  backgroundTaskIds?: string[] | undefined;
  /** True if a prompt that waited has begun this turn directly after the one before it. Absent after the next hook. */
  fromQueue?: boolean | undefined;
}

/** What a session answered at the end of its last turn. */
export interface Result {
  /** ISO 8601 time of the end of the turn. */
  time: string;
  message?: string | undefined;
}

/** How much fits into the context window. The hooks of Claude Code tell it, together with the model that it belongs to. */
export interface ContextWindow {
  model: string;
  /** In tokens. */
  size: number;
}

export type Role = "lead" | "worker";

/** The session name of every lead. A worker cannot have it. */
export const LEAD = "lead";

interface BaseState extends Activity {
  domain: string;
  /** Where claude runs: the worktree of a worker, or the directory of the domain. */
  directory: string;
  /** ISO 8601 */
  created: string;
  /** ISO 8601 time of the last change of status or reason. */
  changed: string;
  /** Stays until the next turn begins, also if the status changes before that, for example with the restart of a lead. */
  result?: Result | undefined;
  /**
   * A new random value for each write, also if nothing else changes. The time of the file cannot tell two writes apart that
   * come in the same millisecond, and its inode number can come back. Absent if an older version of orc wrote the file.
   */
  write?: string | undefined;
  /** Absent until the first tool call or the first end of a turn after a start, and with Claude Code before 2.1.345. */
  window?: ContextWindow | undefined;
}

export interface LeadState extends BaseState {
  role: "lead";
}

/** The model and the effort are those of the time of `orc new`, so that a later change of the config does not reach the worker. */
export interface WorkerState extends BaseState, WorkerOptions {
  role: "worker";
  repo: string;
  branch: string;
  /** The id of the present conversation of Claude Code. The hooks write it. For a lead, it is in presentFile(). */
  conversation?: string | undefined;
  /** The board that the worker shares with others, see board.ts. Absent if it has none. */
  board?: string | undefined;
  /** ISO 8601 time at which orc last opened the worker from the background of Claude Code. */
  opened?: string | undefined;
}

export type SessionState = LeadState | WorkerState;

// Session names have no dot, so "t.json" is a state file and "t.settings.json" is not.
const STATE_FILE = /^([^.]+)\.json$/;

export function sessionFiles(home: string, domain: string, session: string) {
  const base = join(home, domain, "state", session);
  return {
    state: `${base}.json`,
    /** The initial prompt, if there is one. */
    prompt: `${base}.prompt.md`,
    /** For `claude --append-system-prompt-file`. */
    persona: `${base}.persona.md`,
    /** For `claude --settings`. */
    settings: `${base}.settings.json`,
    /** Exists while the user controls the session. */
    control: `${base}.control.json`,
    /** How far a worker has got the posts of its board. */
    seen: `${base}.seen.json`,
    /**
     * Has one line for each start of a conversation with these settings: if it is this session, and its process. The hooks
     * write it, and orc finds with it what runs in the background. The one of a lead stays after `orc lead stop`.
     */
    starts: `${base}.starts`,
  };
}

/**
 * Has the time at which `orc lead new` started the present conversation of a lead. Without the file, all
 * conversations count. It is not a part of the state file, because it must stay after `orc lead stop`.
 */
export function conversationFile(directory: string): string {
  return join(directory, "state", `${LEAD}.since`);
}

/**
 * Has the id of the present conversation of a lead. The hooks write it. It stays after `orc lead stop`, so that the
 * next start continues this conversation.
 */
export function presentFile(directory: string): string {
  return join(directory, "state", `${LEAD}.conversation`);
}

/** Has the name of the robot that `orc web` has chosen for a lead. It stays after `orc lead stop`, so that the lead keeps its face. */
export function robotFile(home: string, domain: string): string {
  return join(home, domain, "state", `${LEAD}.robot`);
}

/** The messages that wait for a session. The daemon delivers them when the session is idle. */
export function mailbox(home: string, domain: string, session: string): string {
  const root = join(home, domain, "mailbox");
  return session === LEAD ? join(root, "inbox") : join(root, "held", session);
}

/** The files that the user added to the prompts of a session. They are not in the worktree, where a worker could commit them. */
export function filesDirectory(home: string, domain: string, session: string): string {
  return join(home, domain, "files", session);
}

/**
 * The copies of the pictures in the answers of a session. An agent reads the files of its prompts, and a lead the directory
 * of its domain, without a question. There, it could read each picture of the user after it has shown it. No domain can
 * have a name with a dot.
 */
export function picturesDirectory(home: string, domain: string, session: string): string {
  return join(home, ".pictures", domain, session);
}

/** Returns the states of a domain by session name. */
export function readStates(home: string, domain: string): Map<string, SessionState> {
  const directory = join(home, domain, "state");
  const names = readDirectory(directory).flatMap((file) => STATE_FILE.exec(file)?.[1] ?? []);
  return new Map(names.sort().map((name) => [name, readState(join(directory, `${name}.json`))]));
}

export function readState(file: string): SessionState {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new OrcError(`cannot read the state file ${file}: ${(error as Error).message}`);
  }
}

/** Creates the state file. The exclusive create also reserves the name against a parallel `orc new`. */
export function createState(file: string, state: SessionState): void {
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(file, serialize(state), { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new OrcError(`session already exists (${file})`);
  }
}

/** The answer of the last turn, if no other turn has begun. An older version of orc did not write it into the state. */
export function resultOf({ status, changed, message, result }: SessionState): Result | undefined {
  return result ?? (status === "done" ? { time: changed, message } : undefined);
}

/** Replaces the activity. Without a `window`, the old one stays. Returns the new state if status or reason changed. */
export function updateActivity(file: string, activity: Activity, window?: ContextWindow): SessionState | undefined {
  const old = readState(file);
  const changed = old.status !== activity.status || old.reason !== activity.reason;
  const { status, reason, tool, message, backgroundTaskIds, fromQueue } = activity;
  const now = new Date().toISOString();
  // Claude can end a second turn without a hook at its start. So "done" is a new result each time.
  const result = status === "done" ? { time: now, message } : status === "working" ? undefined : resultOf(old);
  const state = { ...old, status, reason, tool, message, backgroundTaskIds, fromQueue, changed: changed ? now : old.changed, result, window: window ?? old.window };
  // `orc rm` can remove the session at any time. Do not bring its state back.
  if (!existsSync(file)) return undefined;
  writeState(file, state);
  return changed ? state : undefined;
}

export function updateConversation(file: string, conversation: string): void {
  const state = readState(file);
  // `orc rm` can remove the session at any time.
  if (state.role === "worker" && existsSync(file)) writeState(file, { ...state, conversation });
}

export function writeState(file: string, state: SessionState): void {
  replaceFile(file, serialize(state));
}

export function removeState(home: string, domain: string, session: string): void {
  const { state, prompt, starts, ...others } = sessionFiles(home, domain, session);
  for (const file of Object.values(others)) rmSync(file, { force: true });
  // The mail and the files of a lead stay for the next lead of the domain. `orc lead stop` decides about its first prompt.
  if (session !== LEAD) {
    rmSync(prompt, { force: true });
    rmSync(starts, { force: true });
    rmSync(mailbox(home, domain, session), { recursive: true, force: true });
    rmSync(filesDirectory(home, domain, session), { recursive: true, force: true });
    rmSync(picturesDirectory(home, domain, session), { recursive: true, force: true });
  }
  rmSync(state);
}

function serialize(state: SessionState): string {
  return `${JSON.stringify({ ...state, write: randomUUID() }, null, 2)}\n`;
}

function readDirectory(path: string): string[] {
  try {
    return readdirSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
