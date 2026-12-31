import { existsSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { parseArgs } from "node:util";
import type { Context } from "./commands.ts";
import { CONFIG_DOMAIN } from "./config.ts";
import { readControl } from "./control.ts";
import { OrcError, UsageError } from "./errors.ts";
import { branchExists, countUnmerged, findRepoProblem, git, unsavedWork } from "./git.ts";
import { asksUser, readPresent } from "./present.ts";
import { isLaunching } from "./queue.ts";
import { listSessions, removeWorker, type Session } from "./sessions.ts";
import { readStates, type WorkerState } from "./state.ts";
import { socketName } from "./tmux.ts";

const DEFAULT_DAYS = "7";
const DAY_MS = 24 * 3600 * 1000;

/** orc gc [--days N] [--dry-run] */
export async function runGc(args: string[], context: Context): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { days: { type: "string", default: DEFAULT_DAYS }, "dry-run": { type: "boolean", default: false } },
  });
  if (positionals.length > 0) throw new UsageError("expected no arguments");
  if (!/^\d+$/.test(values.days)) throw new UsageError(`--days must be a whole number, not "${values.days}"`);
  const { config, print, warn } = context;
  const domains = Object.keys(config.domains);

  for (const session of await listSessions(context, domains)) {
    const label = `${session.domain}/${session.name}`;
    if (!isOld(session, Number(values.days))) continue;
    try {
      const reason = await reasonToKeep(context, session);
      if (reason !== undefined) print(`kept ${label}: ${reason}`);
      else if (values["dry-run"]) print(`would remove ${label}`);
      else await removeWorker(context, [label]);
    } catch (error) {
      // One broken worktree must not stop the others.
      if (!(error instanceof OrcError)) throw error;
      warn(`cannot remove ${label}: ${error.message}`);
    }
  }

  const orphans = await findOrphans(context, domains);
  for (const orphan of orphans) print(`orphan: ${orphan}`);
  if (orphans.length === 0) print("no orphans");
}

/** True for a worker that has finished, and that nobody used since then. */
function isOld({ state, running }: Session, days: number): boolean {
  if (state?.role !== "worker") return false;
  if (state.status !== "done" && (state.status !== "exited" || running)) return false;
  return Date.now() - Date.parse(state.changed) >= days * DAY_MS;
}

async function reasonToKeep(context: Context, session: Session): Promise<string | undefined> {
  const { config } = context;
  const { domain, name, state } = session;
  const { repo: repoName, branch, directory } = state as WorkerState;
  if (readControl(config.home, domain, name)) return "the user controls it";
  if (asksUser(await readPresent(context, session))) return "it asks the user a question";
  if (existsSync(directory)) {
    const unsaved = await unsavedWork(directory);
    if (unsaved) return `it has ${unsaved} in ${directory}`;
  }
  const repo = config.domains[domain]?.repos[repoName];
  if (repo === undefined) return `repo "${repoName}" is not in the config`;
  const unmerged = (await branchExists(repo, branch)) ? await countUnmerged(repo, branch) : 0;
  return unmerged > 0 ? `${unmerged} commit(s) of ${branch} are not in the default branch` : undefined;
}

/** Finds what orc created and no longer knows. It only reports, because the files can have work of somebody. */
async function findOrphans(context: Context, domains: string[]): Promise<string[]> {
  const { config } = context;
  const orphans: string[] = [];
  for (const { domain, name, state } of await listSessions(context, domains)) {
    const label = `${domain}/${name}`;
    if (!state) orphans.push(`tmux session ${label} has no state file (look at it with "tmux -L ${socketName(domain)} attach -t =${name}")`);
    else if (state.role === "worker" && state.status !== "queued" && !isLaunching(state) && !existsSync(state.directory)) {
      orphans.push(`session ${label} has no worktree (remove it with "orc rm ${label}")`);
    }
  }
  for (const domain of domains) {
    const root = join(config.home, domain, "worktrees");
    const states = readStates(config.home, domain);
    for (const task of existsSync(root) ? readdirSync(root).sort() : []) {
      if (!states.has(task)) orphans.push(`directory ${join(root, task)} has no session (check its files, then remove it)`);
    }
    for (const repo of Object.values(config.domains[domain]?.repos ?? {})) {
      // It can be an unpacked archive of orc, see checkFiles.
      if (domain === CONFIG_DOMAIN && (await findRepoProblem(repo)) !== undefined) continue;
      const list = (await git(repo, ["worktree", "list", "--porcelain"])).split("\n");
      const paths = list.filter((line) => line.startsWith(`worktree ${root}${sep}`)).map((line) => line.slice("worktree ".length));
      const gone = paths.filter((path) => !existsSync(path) && !states.has(path.slice(root.length + 1).split(sep)[0] ?? ""));
      for (const path of gone) orphans.push(`git still knows the deleted worktree ${path} (run "git -C ${repo} worktree prune")`);
    }
  }
  return orphans;
}
