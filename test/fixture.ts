import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { PresentAccount } from "../src/account.ts";
import type { Context } from "../src/commands.ts";
import { type Config, type Domain, limitToDomain } from "../src/config.ts";
import { startClaude } from "../src/launch.ts";
import type { ProcessResult } from "../src/process.ts";
import { claimWorkers, enqueue } from "../src/queue.ts";
import { Tmux, type TmuxOptions } from "../src/tmux.ts";

const TEMPLATES = mkdtempSync(join(tmpdir(), "orc-test-repos-"));
process.once("exit", () => rmSync(TEMPLATES, { recursive: true }));

/** A temporary orc home, a real git repo and a fake tmux. */
export class Fixture {
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), "orc-test-")));
  readonly home = join(this.root, "home");
  readonly repo = join(this.root, "app");
  readonly claude = join(this.root, "bin/claude");
  readonly claudeConfig = join(this.root, "claude-config");
  readonly domains: Record<string, Domain> = {};
  maxWorkers = 4;
  bind = ["127.0.0.1"];
  /** Claude Code never answers, so no page gets the bar with the usage. */
  readonly account = new PresentAccount(() => new Promise(() => {}));
  readonly env: NodeJS.ProcessEnv = {
    PATH: `/nonexistent:${join(this.root, "bin")}`,
    CLAUDE_CONFIG_DIR: this.claudeConfig,
  };
  /** The ORC_DOMAIN of the caller. */
  callerDomain: string | undefined;
  /** Running tmux sessions by socket. */
  readonly sessions: Record<string, string[]> = {};
  /** The processes of the tmux clients that show a session, by <domain>/<session>. */
  readonly attached = new Map<string, number[]>();
  /** Every tmux command except list-sessions, without the socket. */
  readonly calls: { args: string[]; options: TmuxOptions }[] = [];
  /** Runs before each of those commands. A returned result replaces the normal one. */
  intercept: (command: string) => ProcessResult | undefined = () => undefined;

  /** Handles the commands that read or change the screen, if a test sets it. */
  tui: { tmux: Tmux } | undefined;
  /** Every text that went into a tmux buffer. */
  readonly pasted: string[] = [];

  readonly tmux = new Tmux(async (args, options) => this.fakeTmux(args, options));

  constructor() {
    mkdirSync(join(this.root, "bin"));
    mkdirSync(this.home);
    mkdirSync(join(this.root, "agents"));
    writeFileSync(this.claude, FAKE_CLAUDE, { mode: 0o755 });
    writeFileSync(join(this.root, "bin/orc"), "", { mode: 0o755 });
    this.initRepo("app", "main");
    this.addDomain("web", { app: this.repo });
  }

  dispose(): void {
    rmSync(this.root, { recursive: true });
  }

  get config(): Config {
    const web = { port: 0, bind: this.bind, tokenFile: join(this.home, "web-token"), sounds: {} };
    return { home: this.home, maxWorkers: this.maxWorkers, domains: this.domains, allDomains: this.domains, web };
  }

  addDomain(name: string, repos: Record<string, string>): void {
    this.domains[name] = { name, repos, copy: {}, maxWorkers: 2, checks: [], allow: [], worker: {} };
  }

  /** Creates a repo with one commit and returns its path. */
  initRepo(name: string, branch: string): string {
    const path = join(this.root, name);
    cpSync(this.templateRepo(branch), path, { recursive: true });
    return path;
  }

  /** A repo that no test sees: a copy takes 1 ms, and git takes 10 ms for a new one. */
  private templateRepo(branch: string): string {
    const path = join(TEMPLATES, branch);
    if (!existsSync(path)) {
      mkdirSync(path);
      this.git(path, "init", "-q", "-b", branch);
      this.commit(path, "base");
      // The samples of git: no program runs them, and they are most of the files.
      rmSync(join(path, ".git/hooks"), { recursive: true, force: true });
    }
    return path;
  }

  /**
   * The same as `orc new web t`, but the worktree is a copy: 2 ms of work and not 21. The repo must be as in the constructor.
   * `test/fixture.test.ts` compares both.
   */
  async startWorker(): Promise<void> {
    const directory = this.worktree("t");
    const template = this.templateWorktree();
    cpSync(join(template, "worktree/app"), directory, { recursive: true });
    for (const path of ["worktrees", "refs/heads/orc", "logs/refs/heads/orc"]) {
      cpSync(join(template, "app/.git", path), join(this.repo, ".git", path), { recursive: true });
    }
    // The only two files with an absolute path.
    writeFileSync(join(directory, ".git"), `gitdir: ${join(this.repo, ".git/worktrees/app")}\n`);
    writeFileSync(join(this.repo, ".git/worktrees/app/gitdir"), `${join(directory, ".git")}\n`);

    const now = new Date().toISOString();
    const state = { role: "worker", domain: "web", directory, repo: "app", branch: "orc/web/t", created: now, changed: now, status: "queued" } as const;
    await enqueue(this.home, { name: "t", state }, undefined);
    const context = { config: this.config, tmux: this.tmux, env: this.env };
    const [worker] = await claimWorkers(context, "web/t");
    if (!worker) throw new Error("no slot is free");
    await startClaude(context, this.config.domains.web!, "t", worker.state);
    // The time of a new file is that of the last tick of the kernel, so up to 10 ms ago. Without the wait, a transcript
    // of the test could look older than the worker, and then orc ignores it. orc new takes longer than that.
    await sleep(10);
  }

  /** A repo with the branch and the worktree of a worker, which no test sees. */
  private templateWorktree(): string {
    const root = join(TEMPLATES, "worker");
    if (!existsSync(root)) {
      cpSync(this.templateRepo("main"), join(root, "app"), { recursive: true });
      this.git(join(root, "app"), "worktree", "add", "-q", "--no-track", "-b", "orc/web/t", join(root, "worktree/app"), "main");
    }
    return root;
  }

  /** Writes the text to file.txt and commits it. */
  commit(path: string, text: string): void {
    writeFileSync(join(path, "file.txt"), `${text}\n`);
    this.git(path, "add", ".");
    this.git(path, "commit", "-qm", text);
  }

  git(cwd: string, ...args: string[]): string {
    // Since git 2.47, the maintenance after a commit goes on in the background when git has ended. It removes its lock file
    // from .git/objects then, and a copy of the repo at that moment fails.
    const config = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "maintenance.auto=false"];
    return execFileSync("git", ["-C", cwd, ...config, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  }

  worktree(task: string): string {
    return join(this.home, "web/worktrees", task, "app");
  }

  /** Writes a Claude Code transcript of a task. A negative age is in the future. */
  writeTranscript(task: string, name: string, records: unknown[], ageSeconds = -1): string {
    return this.writeTranscriptOf(this.worktree(task), name, records, ageSeconds);
  }

  writeTranscriptOf(workingDirectory: string, name: string, records: unknown[], ageSeconds = -1): string {
    const directory = join(this.claudeConfig, "projects", workingDirectory.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(directory, { recursive: true });
    const path = join(directory, `${name}.jsonl`);
    writeFileSync(path, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
    const time = Date.now() / 1000 - ageSeconds;
    utimesSync(path, time, time);
    return path;
  }

  /** Lets `claude agents` list a session. Returns its short id. */
  addAgent(conversation: string, { id = conversation.slice(0, 8), cwd = join(this.home, "web"), ...others }: Record<string, unknown> = {}): string {
    const agent = { id, cwd, pid: 100, kind: "background", sessionId: conversation, name: "a task", status: "idle", ...others };
    writeFileSync(join(this.root, "agents", String(id)), JSON.stringify(agent));
    return String(id);
  }

  /** The short ids of the sessions that `claude agents` lists. */
  get agents(): string[] {
    return readdirSync(join(this.root, "agents"));
  }

  /** The calls of `claude agents` and `claude stop`. The others are only a command for tmux. */
  get claudeCalls(): string[] {
    const log = join(this.root, "claude.log");
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  }

  /** Runs a command and returns what it printed. */
  async run(command: (args: string[], context: Context) => Promise<void>, ...args: string[]): Promise<string> {
    const lines: string[] = [];
    await command(args, {
      config: this.callerDomain ? limitToDomain(this.config, this.callerDomain) : this.config,
      tmux: this.tmux,
      env: this.env,
      print: (line) => lines.push(line),
      warn: (line) => lines.push(`warning: ${line}`),
    });
    return lines.join("\n");
  }

  /** Several screens in one command. Each one has its number of lines before it. */
  private async fakeScreens(socket: string, args: string[], options: TmuxOptions): Promise<ProcessResult> {
    const running = this.sessions[socket] ?? [];
    let stdout = "";
    for (const target of args.flatMap((arg, i) => (args[i - 1] === "-t" && args[i - 2] === "-p" && args[i - 3] === "-e" ? [arg] : []))) {
      const name = target.slice(1, -1);
      if (!running.includes(name)) return { code: 1, stdout, stderr: `can't find pane: ${target}` };
      const screen = (await this.tui?.tmux.run(socket.replace("orc-", ""), ["capture-pane", "-e", "-p", "-t", target], options)) ?? "";
      const lines = screen.replace(/\n$/, "").split("\n");
      stdout += `${lines.length}\n${lines.join("\n")}\n`;
    }
    return ok(stdout);
  }

  private async fakeTmux([, socket = "", ...args]: string[], options: TmuxOptions): Promise<ProcessResult> {
    const running = (this.sessions[socket] ??= []);
    if (args[0] === "list-sessions") return ok(running.join("\n"));
    if (args[0] === "list-clients") {
      const pids = this.attached.get(`${socket.replace("orc-", "")}/${args[args.indexOf("-t") + 1]?.replace("=", "")}`) ?? [];
      return ok(pids.map((pid) => `${pid}\n`).join(""));
    }
    if (args.includes("#{pane_height}")) return this.fakeScreens(socket, args, options);
    if (args[0] === "display-message") return ok("");
    if (this.tui) {
      if (options.input !== undefined) this.pasted.push(options.input);
      return ok(await this.tui.tmux.run(socket.replace("orc-", ""), args, options));
    }
    const command = ["new-session", "attach-session", "kill-session"].find((name) => args.includes(name)) ?? "";
    const replaced = this.intercept(command);
    if (replaced) return replaced;
    this.calls.push({ args, options });
    if (command === "new-session") running.push(args[args.indexOf("-s") + 1] ?? "");
    if (command === "kill-session") running.splice(running.indexOf(args.at(-1)?.replace("=", "") ?? ""), 1);
    return ok("");
  }
}

/** Has only `agents --json` and `stop`. The PATH of the tests has no other programs, so it uses what sh has itself. */
const FAKE_CLAUDE = `#!/bin/sh
root="\${0%/bin/claude}"
echo "$*" >> "$root/claude.log"
if [ "$1" = stop ]; then exec /bin/rm "$root/agents/$2"; fi
separator="["
for file in "$root"/agents/*; do
  [ -e "$file" ] || continue
  read -r agent < "$file" || true
  echo "$separator$agent"
  separator=","
done
[ "$separator" = "[" ] && echo "["
echo "]"
`;

function ok(stdout: string): ProcessResult {
  return { code: 0, stdout, stderr: "" };
}
