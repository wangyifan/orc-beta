import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Context } from "./commands.ts";
import { isMac } from "./macos.ts";
import { type Identity, ownConversations } from "./transcript.ts";

/**
 * The background shells of a worker: what its Bash tool started with `run_in_background`. They go on after `claude stop`.
 * Everything here reads /proc, so on macOS orc finds none.
 *
 * CAUTION: this module stops processes, and all agents and services of the user have the same account. The environment
 * alone proves nothing: the daemon that Claude Code shares between all sessions can have the ORC_* variables of this
 * worker. See the entry about `orc rm` and background shells in `.claude/decisions.md` before you relax a condition.
 */

/** From SIGTERM to SIGKILL. */
const TERM_MS = 3_000;
const KILL_MS = 1_000;
const POLL_MS = 50;
/** The MCP servers and hooks of a worker can need a moment to end after it. */
const LINGER_MS = 1_000;

/** Claude Code sends the output of a shell to "<directory>/<conversation>/tasks/<task>.output". */
const OUTPUT = /\/([0-9a-f-]{36})\/tasks\/[^/]+\.output( \(deleted\))?$/;
/** The start of each command line that Claude Code gives to a shell. */
const WRAPPER = /^source \S*\/shell-snapshots\/snapshot-/;

export interface Process {
  pid: number;
  parent: number;
  /** The process that began the session of the kernel. A process leaves its session only on purpose, with setsid(2). */
  session: number;
  /** In ticks since the boot. A new process with the same number has another one. */
  start: number;
}
type Processes = Map<number, Process>;

interface Shell {
  leader: Process;
  command: string;
  /** The shell and its children, as far as orc saw them, by number. A child stays here after its parent has ended. */
  tree: Processes;
}

export class WorkerShells {
  private readonly shells: Shell[] = [];
  /** Processes that a shell started, and that left it. */
  private readonly detached: Processes = new Map();
  private readonly marks: string[];
  private readonly conversations: Set<string>;
  private readonly context: Pick<Context, "print" | "warn">;
  private readonly label: string;

  constructor(context: Pick<Context, "print" | "warn">, identity: Identity, env: Record<string, string>) {
    this.context = context;
    this.label = identity.label;
    this.conversations = ownConversations(identity);
    this.marks = Object.entries(env).map(([name, value]) => `${name}=${value}`);
  }

  /**
   * Notes the shells and their children. Call it before the worker stops: Claude Code can end a shell itself then, and
   * a child that stays has no parent any more that tells where it belongs.
   */
  find(): void {
    const processes = readProcesses();
    for (const leader of processes.values()) {
      if (leader.session !== leader.pid || this.shells.some((shell) => isSame(shell.leader, leader))) continue;
      if (!this.isMarked(leader) || !this.isShell(processes, leader)) continue;
      this.shells.push({ leader, command: describe(leader.pid), tree: new Map([[leader.pid, leader]]) });
    }
    for (const shell of this.shells) this.follow(processes, shell);
  }

  /** The numbers of the shells that still run. */
  running(): number[] {
    const processes = readProcesses();
    return this.shells.filter(({ leader }) => isSame(processes.get(leader.pid), leader)).map(({ leader }) => leader.pid);
  }

  /** Stops the shells and their children. Call it after the worker has stopped. Returns false if there was nothing to stop. */
  async stop(): Promise<boolean> {
    this.find();
    if (this.shells.length === 0) return false;
    const processes = readProcesses();
    const shells = this.shells.filter((shell) => {
      const { tree } = shell;
      const isFree = this.follow(processes, shell).every((process) => !isBelowClaude(processes, process, tree) && !isCaller(processes, process));
      // Somebody continued the conversation, or this command runs in the shell.
      if (!isFree) this.detached.set(shell.leader.pid, shell.leader);
      return isFree;
    });
    const list = () => {
      const now = readProcesses();
      return shells.map((shell) => ({ shell, left: this.follow(now, shell) })).filter(({ left }) => left.length > 0);
    };
    const stopped = list();
    const isForced = new Set<Shell>();
    for (const [signal, timeoutMs] of [["SIGTERM", TERM_MS], ["SIGKILL", KILL_MS]] as const) {
      const done = new Set<string>();
      for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(POLL_MS)) {
        const running = list();
        if (running.length === 0) break;
        for (const { shell, left } of running) {
          if (signal === "SIGKILL") isForced.add(shell);
          for (const process of left) {
            const key = `${process.pid} ${process.start}`;
            if (!done.has(key)) send(process, signal);
            done.add(key);
          }
        }
      }
    }
    const failed = list();
    for (const { shell } of stopped) {
      const { leader, command } = shell;
      const left = failed.find((other) => other.shell === shell)?.left;
      if (left) this.context.warn(`cannot stop ${left.map(({ pid }) => pid).join(", ")} of the background shell ${leader.pid} of ${this.label} (${command})`);
      else this.context.print(`stopped the background shell ${leader.pid} of ${this.label} (${command})${isForced.has(shell) ? " with SIGKILL" : ""}`);
    }
    return stopped.length > 0;
  }

  /** Names the processes that can belong to the worker and still run. It can be a long job that the user wants. */
  async nameOthers(): Promise<void> {
    let others = this.findOthers();
    for (const deadline = Date.now() + LINGER_MS; others.length > 0 && Date.now() < deadline; others = this.findOthers()) await sleep(POLL_MS);
    for (const { pid } of others) {
      this.context.warn(`left process ${pid} alone (${describe(pid)}): it can come from ${this.label}, but it left its shell, or orc is not sure about it. If nobody needs it, run "kill ${pid}"`);
    }
  }

  private findOthers(): Process[] {
    const processes = readProcesses();
    const others = [...processes.values()].filter((process) => {
      if (isSame(this.detached.get(process.pid), process)) return true;
      if (!this.isMarked(process) || this.shells.some(({ tree }) => isSame(tree.get(process.pid), process))) return false;
      return !isClaude(process.pid) && !isBelowClaude(processes, process) && !isCaller(processes, process);
    });
    // One line for a job, and not for each of its children.
    return others.filter(({ parent }) => !others.some(({ pid }) => pid === parent));
  }

  /** Adds new children to the tree of a shell, and returns the processes of the tree that still run, parents first. */
  private follow(processes: Processes, { leader, tree }: Shell): Process[] {
    const ordered = [...processes.values()].sort((a, b) => a.start - b.start || a.pid - b.pid);
    const isIn = (process: Process | undefined) => process !== undefined && isSame(tree.get(process.pid), process);
    // setsid and a daemon leave the session. nohup ignores the signal, and its children do too.
    const shellIgnores = ignoresHangup(leader.pid);
    const hasLeft = ({ pid, session }: Process) => session !== leader.pid || (!shellIgnores && ignoresHangup(pid));
    for (const process of ordered) {
      // A child can leave after orc saw it.
      if (process.pid === leader.pid || !isIn(process) || !hasLeft(process)) continue;
      tree.delete(process.pid);
      this.detached.set(process.pid, process);
    }
    // Again, because the numbers can start from 1 again, and a child then stands before its parent.
    for (let size = -1; size !== tree.size; ) {
      size = tree.size;
      for (const process of ordered) {
        if (isIn(process) || !isIn(processes.get(process.parent))) continue;
        (hasLeft(process) ? this.detached : tree).set(process.pid, process);
      }
    }
    return ordered.filter(isIn);
  }

  /** True if the process started with the ORC_* variables of the worker. Never print this file: it has secrets. */
  private isMarked({ pid }: Process): boolean {
    const words = readWords(pid, "environ");
    return this.marks.every((mark) => words.includes(mark));
  }

  /** True if Claude Code started this process as a shell, in a conversation of the worker. */
  private isShell(processes: Processes, { pid, parent }: Process): boolean {
    const conversation = OUTPUT.exec(readOutput(pid))?.[1];
    if (conversation === undefined || !this.conversations.has(conversation)) return false;
    // A program that left a shell with setsid can have the same output. But its parent is not Claude Code.
    if (processes.has(parent) && isClaude(parent)) return true;
    const [, option, command = ""] = readWords(pid, "cmdline");
    return option === "-c" && WRAPPER.test(command);
  }
}

/** Reads the processes of this computer without the ones that have ended. */
function readProcesses(): Processes {
  const processes: Processes = new Map();
  if (isMac) return processes;
  for (const name of readdirSync("/proc")) {
    const process = /^\d+$/.test(name) && readProcess(Number(name));
    if (process) processes.set(process.pid, process);
  }
  return processes;
}

export function readProcess(pid: number): Process | undefined {
  const text = readFile(pid, "stat");
  // The name of the program stands in brackets, and can have spaces and brackets itself.
  const [state, parent, , session, ...others] = text.slice(text.lastIndexOf(")") + 2).split(" ");
  if (state === undefined || state === "" || state === "Z" || state === "X") return undefined;
  return { pid, parent: Number(parent), session: Number(session), start: Number(others[15]) };
}

function isSame(a: Process | undefined, b: Process | undefined): boolean {
  return a !== undefined && b !== undefined && a.pid === b.pid && a.start === b.start;
}

/** Looks again directly before the signal, because another program can have the number now. */
export function send({ pid, start, session }: Process, signal: NodeJS.Signals): void {
  const now = readProcess(pid);
  if (now?.start !== start || now.session !== session) return;
  try {
    process.kill(pid, signal);
  } catch {
    // It has just ended, or it belongs to another user. The caller looks again.
  }
}

/** Returns the parents of a process, the nearest first. */
function parentsOf(processes: Processes, { parent }: Process): Process[] {
  const parents: Process[] = [];
  for (let next = processes.get(parent); next && !parents.includes(next); next = processes.get(next.parent)) parents.push(next);
  return parents;
}

/** True if a conversation still runs above the process. One that a shell of the worker started itself does not count. */
function isBelowClaude(processes: Processes, process: Process, tree?: Processes): boolean {
  return parentsOf(processes, process).some((parent) => !isSame(tree?.get(parent.pid), parent) && isClaude(parent.pid));
}

/** True for the process of this command and all processes above it. */
function isCaller(processes: Processes, { pid }: Process): boolean {
  const self = processes.get(process.pid);
  return self !== undefined && [self, ...parentsOf(processes, self)].some((caller) => caller.pid === pid);
}

/** Also true for the daemon of Claude Code and its other processes. They write their title over the command line. */
function isClaude(pid: number): boolean {
  return basename(readWords(pid, "cmdline")[0]?.split(" ")[0] ?? "") === "claude";
}

function ignoresHangup(pid: number): boolean {
  const mask = /^SigIgn:\s*([0-9a-f]+)/m.exec(readFile(pid, "status"))?.[1];
  return mask !== undefined && (Number.parseInt(mask.slice(-1), 16) & 1) === 1;
}

/** Returns the program and at most one plain word after it. The rest can have a secret. */
function describe(pid: number): string {
  const words = readWords(pid, "cmdline");
  const [program = "", option, command = ""] = words;
  // Claude Code puts the command between other steps, in single quotes.
  const [, own] = option === "-c" && WRAPPER.test(command) ? command.split("&& eval '", 2) : [];
  const [first = "", second, ...others] = own === undefined ? words.filter(Boolean) : (own.split("'")[0] ?? "").trim().split(/\s+/);
  const isPlain = (word: string | undefined) => word !== undefined && /^[\w./][\w./-]{0,31}$/.test(word);
  const name = basename(first);
  if (!isPlain(name)) return `${basename(program.split(" ")[0] ?? "").replace(/[^\w.-]/g, "")} …`;
  const isCut = own?.includes("'\"'\"'") || others.length > 0;
  return isPlain(second) ? `${name} ${second}${isCut ? " …" : ""}` : `${name}${second !== undefined || isCut ? " …" : ""}`;
}

function readWords(pid: number, file: "cmdline" | "environ"): string[] {
  return readFile(pid, file).split("\0");
}

function readFile(pid: number, file: "cmdline" | "environ" | "stat" | "status"): string {
  try {
    return readFileSync(`/proc/${pid}/${file}`, "utf8");
  } catch {
    return ""; // It has ended, or it belongs to another user.
  }
}

function readOutput(pid: number): string {
  try {
    return readlinkSync(`/proc/${pid}/fd/1`);
  } catch {
    return "";
  }
}
