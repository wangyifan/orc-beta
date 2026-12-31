import { existsSync, rmdirSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { findInBackground, stopCommands, stopSessions, type BackgroundSession, type BackgroundSessions } from "./background.ts";
import type { Context } from "./commands.ts";
import { findDomain } from "./config.ts";
import { readControl, takeControl } from "./control.ts";
import { OrcError, UsageError } from "./errors.ts";
import { branchExists, countUnmerged, defaultBranchRefs, git, isWorktree, unsavedWork } from "./git.ts";
import { withLock } from "./lock.ts";
import { hasLead } from "./mailbox.ts";
import { type Present, readPresents } from "./present.ts";
import { cancelQueued } from "./queue.ts";
import { sessionEnv } from "./settings.ts";
import { WorkerShells } from "./shells.ts";
import { readStates, removeState, sessionFiles, type SessionState, updateActivity, type WorkerState } from "./state.ts";
import { readTitle } from "./title.ts";
import { toolName } from "./tools.ts";
import { workerIdentity } from "./transcript.ts";

export interface Session {
  domain: string;
  name: string;
  /** False if tmux has no such session, for example because claude exited. */
  running: boolean;
  /** Absent for a tmux session that `orc new` did not create. */
  state: SessionState | undefined;
}

/** orc ls [<domain>] */
export async function runLs(args: string[], context: Context): Promise<void> {
  const { positionals } = parseArgs({ args, allowPositionals: true });
  if (positionals.length > 1) throw new UsageError("expected at most one <domain>");
  const { config, env, print } = context;
  const domains = positionals[0] === undefined ? Object.keys(config.domains) : [findDomain(config, positionals[0]).name];
  const sessions = await listSessions(context, domains);
  if (sessions.length === 0) {
    print("no sessions");
    return;
  }
  const presents = await readPresents(context, sessions);
  const now = Date.now();
  const titles = sessions.map(({ state }) => state && readTitle(env, state));
  const hasTitles = titles.some((title) => title !== undefined);
  const rows = sessions.map((session, i) => {
    const { domain, name, state } = session;
    return [
      `${domain}/${name}`,
      state?.role === "worker" ? state.repo : "-",
      state?.role === "worker" ? state.branch : "-",
      formatStatus(presents[i]) + (readControl(config.home, domain, name) ? " [user]" : ""),
      state ? formatAge(now - Date.parse(state.created)) : "-",
      ...(hasTitles ? [quoteTitle(titles[i])] : []),
    ];
  });
  const header = ["SESSION", "REPO", "BRANCH", "STATUS", "AGE", ...(hasTitles ? ["NAME"] : [])];
  for (const line of formatTable([header, ...rows])) print(line);
}

/** orc attach <session> */
export async function runAttach(args: string[], context: Context): Promise<void> {
  const { positionals } = parseArgs({ args, allowPositionals: true });
  const session = await findSession(context, positionals);
  requireRunning(session);
  const { config, tmux, print } = context;
  const { domain, name } = session;
  const takesOver = takeOver(context, session);
  await tmux.attach(domain, name);
  if (takesOver && hasLead(config.home, domain) && readControl(config.home, domain, name)) {
    print(`the lead waits until you run "orc release ${domain}/${name}" (or 10 minutes)`);
  }
}

/** Gives a worker to the user who attaches to it, or who types in its web terminal while no dialog is open. Returns true if that changed something for a lead. */
export function takeOver({ config }: Pick<Context, "config">, { domain, name, state }: Session): boolean {
  if (config.scope !== undefined || state?.role !== "worker") return false;
  takeControl(config.home, domain, name);
  return true;
}

/** orc rm <session> [--keep-branch] */
export async function runRm(args: string[], context: Context): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { "keep-branch": { type: "boolean", default: false } },
  });
  await removeWorker(context, positionals, values["keep-branch"]);
}

export async function removeWorker(context: Context, positionals: string[], keepBranch = false): Promise<void> {
  const { domain, name } = await findSession(context, positionals);
  // Find it again, because the daemon could have opened it in a terminal before the lock.
  await lockSessions(context.config.home, domain, async () => removeSession(context, await findSession(context, [`${domain}/${name}`]), keepBranch));
}

async function removeSession(context: Context, { domain, name, running, state }: Session, keepBranch: boolean): Promise<void> {
  const { config, tmux, print, warn } = context;
  if (!state) throw new OrcError(`${domain}/${name} has no state file, so orc did not create it`);
  if (state.role === "lead") throw new OrcError(`${domain}/${name} is a lead (use "orc lead stop ${domain}")`);
  if (config.scope !== undefined && readControl(config.home, domain, name)) {
    throw new OrcError(`the user controls ${domain}/${name} now, so only the user can remove it`);
  }
  if (state.status === "queued" && (await cancelQueued(config.home, domain, name))) {
    print(`removed ${domain}/${name} from the queue`);
    return;
  }
  const repo = findDomain(config, domain).repos[state.repo];
  if (repo === undefined) throw new OrcError(`repo "${state.repo}" of ${domain}/${name} is not in the config`);

  // Check before the stop, so that a refusal changes nothing and ends no turn.
  const { branch, directory: worktree } = state;
  const label = `${domain}/${name}`;
  const findUnsaved = async () => (existsSync(worktree) ? await unsavedWork(worktree) : undefined);
  const unsaved = await findUnsaved();
  if (unsaved) throw new OrcError(`${label} has ${unsaved} in ${worktree} (commit or discard them first)`);
  const own = await findOwnToStop(context, name, state);

  const shells = new WorkerShells(context, workerIdentity(config.home, name, state), sessionEnv(config, domain, name));
  shells.find();

  // First the background, because Claude Code can refuse. Then nothing has changed.
  const { left } = await stopSessions(context, own);
  if (left.length > 0) {
    throw new OrcError(`removed nothing, because ${label} still runs in the background of Claude Code (run ${stopCommands(left)}, then try again)`);
  }
  if (running) await tmux.killSession(domain, name);
  // Again, because claude can write until it has stopped.
  const checkAgain = async () => {
    const late = await findUnsaved();
    if (!late) return;
    updateActivity(sessionFiles(config.home, domain, name).state, { status: "exited", message: `"orc rm" stopped it, and kept its ${late}.` });
    const pids = shells.running();
    const still = pids.length > 0 ? `. Its background shells still run: ${pids.join(", ")}` : "";
    throw new OrcError(`stopped ${label}, but removed nothing: it has ${late} in ${worktree} from its last moment (commit or discard them, or continue with "orc resume ${label}")${still}`);
  };
  if (running || own.length > 0) await checkAgain();
  // Only now, so that a refusal stops no shell. And one more look, because a shell can write until its end too.
  if (await shells.stop()) await checkAgain();
  await shells.nameOthers();
  // No --force: git refuses if there is a new file after all.
  if (existsSync(worktree) || (await isWorktree(repo, worktree))) await git(repo, ["worktree", "remove", worktree]);
  removeEmptyDirectory(dirname(worktree));

  let branchResult = "already gone";
  if (await branchExists(repo, branch)) {
    const unmerged = await countUnmerged(repo, branch);
    if (keepBranch) {
      branchResult = "kept";
    } else if (unmerged > 0) {
      branchResult = "kept";
      const [base] = await defaultBranchRefs(repo);
      warn(`kept branch ${branch}: ${unmerged} commit(s) are not in ${base}`);
    } else {
      await git(repo, ["branch", "-D", branch]);
      branchResult = "deleted";
    }
  }
  // Last, so that a failed rm can run again.
  removeState(config.home, domain, name);
  print(`removed ${domain}/${name} (branch ${branch} ${branchResult})`);
}

/** Returns what runs of a worker in the background of Claude Code. Throws in case of doubt, because its files are about to go. */
async function findOwnToStop({ config, env }: Context, name: string, state: WorkerState): Promise<BackgroundSession[]> {
  const label = `${state.domain}/${name}`;
  let sessions: BackgroundSessions;
  try {
    sessions = await findInBackground(env, workerIdentity(config.home, name, state));
  } catch (error) {
    throw new OrcError(`removed nothing, because orc cannot see if ${label} runs in the background of Claude Code: ${(error as Error).message} (try again, or update Claude Code)`);
  }
  const { own, others } = sessions;
  if (others.length === 0) return own;
  const names = others.map((session) => `"${session.name}" (${session.id})`).join(" and ");
  throw new OrcError(`removed nothing, because ${names} runs in the worktree of ${label}, and orc does not know it as this worker. It can be a session of the user. If nobody needs it, run ${stopCommands(others)}, then try again`);
}

/**
 * Locks the start and the end of the sessions of a domain. Without it, the daemon could take a session
 * that another command stops or starts for one that crashed.
 */
export function lockSessions(home: string, domain: string, action: () => Promise<void>): Promise<void> {
  return withLock(home, `sessions-${domain}`, action);
}

export function requireRunning({ domain, name, running, state }: Session): void {
  if (running) return;
  if (state?.status === "queued") throw new OrcError(`${domain}/${name} is still in the queue`);
  const hint = state?.role === "worker" ? ` (continue it with "orc resume ${domain}/${name}", or remove it with "orc rm")` : "";
  throw new OrcError(`${domain}/${name} has exited${hint}`);
}

/** Merges what tmux and the state files know. */
export async function listSessions({ config, tmux }: Pick<Context, "config" | "tmux">, domains: string[]): Promise<Session[]> {
  const perDomain = await Promise.all(
    domains.map(async (domain) => {
      const running = await tmux.listSessions(domain);
      const states = readStates(config.home, domain);
      const names = [...new Set([...states.keys(), ...running])].sort();
      return names.map((name) => ({ domain, name, running: running.includes(name), state: states.get(name) }));
    }),
  );
  return perDomain.flat();
}

/** Finds a session by <domain>/<session>, or by <session> if only one domain has that name. */
export async function findSession(context: Context, positionals: string[]): Promise<Session> {
  const [address] = positionals;
  if (address === undefined || positionals.length > 1) throw new UsageError("expected one <session>");
  const slash = address.indexOf("/");
  const domains = slash < 0 ? Object.keys(context.config.domains) : [findDomain(context.config, address.slice(0, slash)).name];
  const name = address.slice(slash + 1);
  const [found, ...others] = (await listSessions(context, domains)).filter((session) => session.name === name);
  if (!found) throw new OrcError(`no session "${address}" (run "orc ls")`);
  if (others.length > 0) {
    const matches = [found, ...others].map((session) => `${session.domain}/${name}`);
    throw new OrcError(`"${name}" is ambiguous: ${matches.join(", ")}`);
  }
  return found;
}

function removeEmptyDirectory(path: string): void {
  try {
    rmdirSync(path);
  } catch (error) {
    // The user can keep other files there. They are not ours to delete.
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTEMPTY") throw error;
  }
}

/** The name is free text. In quotes and in the last column, it cannot look like the id or the status of a session. */
function quoteTitle(title: string | undefined): string {
  return title === undefined ? "-" : `"${title.replaceAll('"', "'")}"`;
}

function formatStatus({ status, reason, tool, backgroundTasks: tasks }: Omit<Present, "changed" | "dialog"> = { status: "exited" }): string {
  const detail = status === "working" ? tool && toolName(tool) : status === "waiting" ? reason : undefined;
  const details = [detail, tasks && `${tasks} task${tasks === 1 ? "" : "s"}`].filter(Boolean);
  return details.length > 0 ? `${status} (${details.join(", ")})` : status;
}

export function formatAge(milliseconds: number): string {
  const minutes = Math.floor(milliseconds / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export function formatTable(rows: string[][]): string[] {
  const widths = (rows[0] ?? []).map((_, column) => Math.max(...rows.map((row) => row[column]?.length ?? 0)));
  return rows.map((row) => row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join("  ").trimEnd());
}
