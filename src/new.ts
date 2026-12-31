import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { checkBoard, createBoard } from "./board-command.ts";
import type { Context } from "./commands.ts";
import { checkWorkerOptions, type Domain, findDomain, NAME } from "./config.ts";
import { TAGS } from "./control.ts";
import { warnWithoutDaemon } from "./daemon-status.ts";
import { OrcError, UsageError } from "./errors.ts";
import { branchExists, defaultBranchRefs, git, isIgnored } from "./git.ts";
import { findProgram, startClaude } from "./launch.ts";
import { hasLead } from "./mailbox.ts";
import { claimWorkers, enqueue, type QueuedWorker } from "./queue.ts";
import { LEAD, removeState, sessionFiles, type WorkerState } from "./state.ts";
import { socketName } from "./tmux.ts";

// Linux rejects a single argument of 128 KiB or more. The rest is for the line that orc adds.
const MAX_PROMPT_BYTES = 127 * 1024;

/**
 * orc new <domain> <task> [--repo R] [--prompt FILE] [--model M] [--effort LEVEL] [--board B]: starts a worker, or puts it into the
 * queue if no slot is free.
 */
export async function runNew(args: string[], context: Context): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { repo: { type: "string" }, prompt: { type: "string" }, model: { type: "string" }, effort: { type: "string" }, board: { type: "string" } },
  });
  const [domainName, task] = positionals;
  if (domainName === undefined || task === undefined || positionals.length > 2) {
    throw new UsageError("expected <domain> and <task>");
  }
  const options = checkWorkerOptions(values, (key, problem) => {
    throw new UsageError(`--${key} ${problem}`);
  });
  const prompt = values.prompt === undefined ? undefined : readPrompt(values.prompt);
  const { config, tmux, env, print } = context;
  const domain = findDomain(config, domainName);
  if (!NAME.test(task)) throw new OrcError(`task name "${task}" must match ${NAME.source}`);
  if (task === LEAD) throw new OrcError(`task name "${LEAD}" is reserved for the lead session`);
  const repo = findRepo(domain, values.repo);
  if (prompt !== undefined) checkPrompt(prompt);
  // Fail now, because the daemon can start the worker much later.
  findProgram("claude", env);
  await defaultBranchRefs(repo.path);
  if ((await tmux.listSessions(domain.name)).includes(task)) {
    throw nameIsTaken(task, `tmux session "${task}" already exists on socket ${socketName(domain.name)}`);
  }

  const stateFile = sessionFiles(config.home, domain.name, task).state;
  if (existsSync(stateFile)) throw nameIsTaken(task, `session already exists (${stateFile})`);
  const { board } = values;
  const others = board === undefined ? [] : checkBoard(config.home, domain.name, board, task);
  const branch = `orc/${domain.name}/${task}`;
  if (await branchExists(repo.path, branch)) throw nameIsTaken(task, `branch ${branch} already exists in ${repo.path}`);

  const label = `${domain.name}/${task}`;
  const directory = join(config.home, domain.name, "worktrees", task, repo.name);
  const now = new Date().toISOString();
  const state: WorkerState = {
    ...{ role: "worker", domain: domain.name, directory, repo: repo.name, branch },
    ...{ created: now, changed: now, status: "queued" },
    ...domain.worker,
    // Each option wins over the default of the domain.
    ...options,
    ...(board !== undefined && { board }),
  };
  // The tag tells the worker who speaks, and the hooks that nobody typed this prompt.
  const sender = config.scope === undefined ? "the user" : "your lead";
  await enqueue(config.home, { name: task, state }, prompt && `${TAGS.orc} Task from ${sender}:\n\n${prompt}`);
  if (board !== undefined) createBoard(config.home, domain.name, board);
  const boardLine = board === undefined ? [] : [`  board     ${board} (${others.length > 0 ? `with ${others.join(", ")}` : "new, nobody else is on it"})`];
  const [worker] = await claimWorkers(context, label);
  if (worker) {
    const base = await launchWorker(context, worker);
    print(`created ${label}`);
    print(`  branch    ${branch} (from ${base})`);
    print(`  worktree  ${directory}`);
    for (const line of boardLine) print(line);
    print(`  attach    orc attach ${label}`);
  } else {
    print(`queued ${label} (it starts when another worker is done)`);
    for (const line of boardLine) print(line);
  }
  if (!worker || hasLead(config.home, domain.name)) await warnWithoutDaemon(context);
}

/** The reader is mostly a lead, so this says what to do and not only what orc found. */
function nameIsTaken(task: string, reason: string): OrcError {
  return new OrcError(`the name "${task}" is taken. Choose another name (${reason})`);
}

/** Creates the worktree of a claimed worker and starts claude. Returns the base of the branch. */
export async function launchWorker(context: Pick<Context, "config" | "tmux" | "env">, worker: QueuedWorker): Promise<string> {
  const { home } = context.config;
  const { name, state } = worker;
  const { directory, branch } = state;
  const undo = [() => removeState(home, state.domain, name)];
  try {
    const domain = findDomain(context.config, state.domain);
    const { path } = findRepo(domain, state.repo);
    const [base] = await defaultBranchRefs(path);
    const commit = await git(path, ["rev-parse", "--short", base]);
    await git(path, ["worktree", "add", "--no-track", "-b", branch, directory, base]);
    undo.push(async () => {
      await git(path, ["worktree", "remove", "--force", directory]);
      await git(path, ["branch", "-D", branch]);
      rmdirSync(dirname(directory));
    });
    for (const file of domain.copy[state.repo] ?? []) await copyIgnoredFile(path, directory, file);
    await startClaude(context, domain, name, state);
    return `${base} ${commit}`;
  } catch (error) {
    // Everything here was created for this worker, so nothing of value is lost.
    const leftovers: string[] = [];
    for (const step of undo.reverse()) {
      try {
        await step();
      } catch (undoError) {
        leftovers.push(`\n  cleanup failed: ${(undoError as Error).message}`);
      }
    }
    if (leftovers.length === 0) throw error;
    throw new OrcError(`${(error as Error).message}${leftovers.join("")}`);
  }
}

/** Copies a file, such as .env.local, that only the main checkout has. */
async function copyIgnoredFile(repo: string, worktree: string, file: string): Promise<void> {
  // The file can have secrets, and a worker commits what git does not ignore.
  if (!(await isIgnored(worktree, file))) throw new OrcError(`cannot copy ${file}: git does not ignore it`);
  const target = join(worktree, file);
  try {
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(repo, file), target);
    chmodSync(target, 0o600);
  } catch (error) {
    throw new OrcError(`cannot copy ${file}: ${(error as Error).message}`);
  }
}

function findRepo(domain: Domain, wanted: string | undefined): { name: string; path: string } {
  const names = Object.keys(domain.repos);
  const known = `repos of ${domain.name}: ${names.join(", ")}`;
  if (wanted === undefined && names.length > 1) throw new UsageError(`--repo is required (${known})`);
  const name = wanted ?? names[0] ?? "";
  const path = Object.hasOwn(domain.repos, name) ? domain.repos[name] : undefined;
  if (path === undefined) throw new OrcError(`unknown repo "${name}" (${known})`);
  return { name, path };
}

function readPrompt(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    throw new OrcError(`cannot read the prompt: ${(error as Error).message}`);
  }
}

export function checkPrompt(prompt: string): void {
  if (prompt.trim() === "") throw new OrcError("the prompt is empty");
  if (Buffer.byteLength(prompt) > MAX_PROMPT_BYTES) throw new OrcError(`the prompt is larger than ${MAX_PROMPT_BYTES} bytes`);
}
