import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import type { IPty } from "node-pty";
import { OrcError } from "./errors.ts";
import { isMac, wordsOfProcess } from "./macos.ts";
import { isRunning, type ProcessOptions, type ProcessResult, runProcess } from "./process.ts";

const EXIT_TIMEOUT_MS = 5_000;

/** Until a client attaches. The default of 80x24 cuts off the start of a longer dialog. */
const SIZE = ["-x", "120", "-y", "50"];

/** Marks the tmux clients of the web UI, in their environment. */
const WEB_TERMINAL = "ORC_WEB_TERMINAL";

export type TmuxOptions = Pick<ProcessOptions, "input" | "interactive">;
/** A tmux client in a pseudo terminal. */
export type Terminal = Pick<IPty, "onData" | "onExit" | "write" | "resize" | "pause" | "resume" | "kill">;
export type TmuxRunner = (args: string[], options: TmuxOptions) => Promise<ProcessResult>;

/** The only module that starts tmux. Tests pass a fake runner. */
export class Tmux {
  private readonly runner: TmuxRunner;

  constructor(runner: TmuxRunner = runTmux) {
    this.runner = runner;
  }

  /** Runs one tmux command on the socket of the domain. Throws if tmux fails. */
  async run(domain: string, args: string[], options: TmuxOptions = {}): Promise<string> {
    const result = await this.exec(domain, args, options);
    if (result.code !== 0) throw tmuxError(args, result);
    return result.stdout;
  }

  /** Returns session names. A domain with no tmux server has no sessions. */
  async listSessions(domain: string): Promise<string[]> {
    const args = ["list-sessions", "-F", "#{session_name}"];
    const result = await this.exec(domain, args);
    if (result.code === 0) return result.stdout.split("\n").filter(Boolean);
    if (isServerMissing(result)) return [];
    throw tmuxError(args, result);
  }

  /** Starts a detached session, and the server of the domain if it does not run. */
  async newSession(
    domain: string,
    session: string,
    directory: string,
    env: Record<string, string>,
    command: string[],
  ): Promise<void> {
    // The most recent client, SSH or web, sets the window size.
    const variables = Object.entries(env).flatMap(([name, value]) => ["-e", `${name}=${value}`]);
    const setup = ["start-server", ";", "set-option", "-g", "window-size", "latest", ";"];
    await this.run(domain, [...setup, "new-session", "-d", ...SIZE, "-s", session, "-c", directory, ...variables, ...command]);
  }

  /** Connects the terminal to a session. Returns when the user detaches or the session ends. */
  async attach(domain: string, session: string): Promise<void> {
    await this.run(domain, ["attach-session", "-t", exactly(session)], { interactive: true });
  }

  /** Connects a new pseudo terminal to a session, for the web UI. */
  async openTerminal(domain: string, session: string, cols: number, rows: number): Promise<Terminal> {
    // A native module that no other command needs.
    const { spawn } = await import("node-pty");
    // "-u": a service can have no UTF-8 locale. Then tmux would replace the lines of a box.
    const args = ["-u", "-L", socketName(domain), "attach-session", "-t", exactly(session)];
    const env = { ...withoutClaudeSession(process.env), [WEB_TERMINAL]: "1" };
    return spawn("tmux", args, { name: "xterm-256color", cols, rows, env });
  }

  /** True if a terminal shows the session now, for example with `orc attach`. The web UI does not count. */
  async isAttached(domain: string, session: string): Promise<boolean> {
    const pids = await this.run(domain, ["list-clients", "-t", exactly(session), "-F", "#{client_pid}"]);
    const areWeb = await Promise.all(pids.split("\n").filter(Boolean).map(isWebTerminal));
    return areWeb.includes(false);
  }

  /** Stops a session and waits for its program, which can still write files after the signal. */
  async killSession(domain: string, session: string): Promise<void> {
    const pid = Number(await this.run(domain, ["display-message", "-p", "-t", paneOf(session), "#{pane_pid}"]));
    await this.run(domain, ["kill-session", "-t", exactly(session)]);
    const deadline = Date.now() + EXIT_TIMEOUT_MS;
    while (pid > 0 && isRunning(pid) && Date.now() < deadline) await sleep(50);
  }

  /**
   * Returns the newest rows of the history and all rows of the screen, with style escape sequences. tmux does not run the
   * program of the session between the two commands, so the rows belong together. `size` is the length of the whole history.
   */
  async captureRows(domain: string, session: string, limit: number): Promise<{ size: number; rows: string[] }> {
    const target = ["-t", paneOf(session)];
    const size = ["display-message", "-p", ...target, "#{history_size}", ";"];
    const output = await this.run(domain, [...size, "capture-pane", "-e", "-p", "-S", `-${limit}`, ...target]);
    const [first, ...rows] = output.replace(/\n$/, "").split("\n");
    return { size: Number(first), rows };
  }

  /** Returns the visible screen of a session, with style escape sequences. */
  async captureScreen(domain: string, session: string): Promise<string> {
    return this.run(domain, ["capture-pane", "-e", "-p", "-t", paneOf(session)]);
  }

  /** Returns the visible screens of several sessions with one tmux process. A session that has just ended is missing. */
  async captureScreens(domain: string, sessions: string[]): Promise<Map<string, string>> {
    const screens = new Map<string, string>();
    if (sessions.length === 0) return screens;
    const commands = sessions.map((session) => {
      const target = ["-t", paneOf(session)];
      return ["display-message", "-p", ...target, "#{pane_height}", ";", "capture-pane", "-e", "-p", ...target];
    });
    const { code, stdout } = await this.exec(domain, commands.flatMap((command, i) => (i === 0 ? command : [";", ...command])));
    if (code !== 0) {
      // tmux stops at the first session that it does not find. One session needs no second try.
      if (sessions.length === 1) return screens;
      const parts = await Promise.all(sessions.map((session) => this.captureScreens(domain, [session])));
      return new Map(parts.flatMap((part) => [...part]));
    }
    const lines = stdout.split("\n");
    let row = 0;
    for (const session of sessions) {
      const height = Number(lines[row]);
      screens.set(session, `${lines.slice(row + 1, row + 1 + height).join("\n")}\n`);
      row += 1 + height;
    }
    return screens;
  }

  /** Inserts text as a bracketed paste, so that its newlines do not submit it. */
  async paste(domain: string, session: string, text: string): Promise<void> {
    const buffer = `orc-${session}`;
    await this.run(domain, ["load-buffer", "-b", buffer, "-"], { input: text });
    await this.run(domain, ["paste-buffer", "-p", "-d", "-b", buffer, "-t", paneOf(session)]);
  }

  /** Presses keys, such as "Enter", "Down" or "1". */
  async pressKeys(domain: string, session: string, keys: string[]): Promise<void> {
    // In copy mode, tmux would take the keys itself.
    const leaveCopyMode = ["copy-mode", "-q", "-t", paneOf(session), ";"];
    await this.run(domain, [...leaveCopyMode, "send-keys", "-t", paneOf(session), ...keys]);
  }

  private exec(domain: string, args: string[], options: TmuxOptions = {}): Promise<ProcessResult> {
    return this.runner(["-L", socketName(domain), ...args], options);
  }
}

export function socketName(domain: string): string {
  return `orc-${domain}`;
}

/** The client itself has the mark, so a restart of the web server or the daemon loses nothing. */
async function isWebTerminal(pid: string): Promise<boolean> {
  try {
    const words = isMac ? await wordsOfProcess(pid) : readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
    return words.includes(`${WEB_TERMINAL}=1`);
  } catch {
    // In case of doubt, the user keeps the control.
    return false;
  }
}

// Without "=", tmux also accepts a prefix of a session name.
function exactly(session: string): string {
  return `=${session}`;
}

// tmux needs the ":" to accept an exact session name as a pane target.
function paneOf(session: string): string {
  return `${exactly(session)}:`;
}

/**
 * Removes the variables of the calling Claude Code session. A lead calls orc through Bash, and a
 * new tmux server would pass the lead's session id and messaging token to every worker.
 * Login and provider settings stay.
 */
export function withoutClaudeSession(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (!env.CLAUDECODE) return env;
  const keep = /^(CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_.*)$/;
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => keep.test(name) || !/^(CLAUDE|AI_AGENT$)/.test(name)),
  );
}

// tmux prints the first form if the socket file is stale, the second if it does not exist.
function isServerMissing({ stderr }: ProcessResult): boolean {
  return (
    stderr.startsWith("no server running on") ||
    /^error connecting to .*\(No such file or directory\)/.test(stderr)
  );
}

function tmuxError(args: string[], { code, stderr }: ProcessResult): OrcError {
  // After setup commands, the last command is the one that matters.
  const command = args[args.lastIndexOf(";") + 1];
  return new OrcError(`tmux ${command} failed (exit ${code}): ${stderr.trim()}`);
}

function runTmux(args: string[], options: TmuxOptions): Promise<ProcessResult> {
  return runProcess("tmux", args, { ...options, env: withoutClaudeSession(process.env) });
}
