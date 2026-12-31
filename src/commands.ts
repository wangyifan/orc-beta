import { runApprove } from "./approve.ts";
import { runBoard, runPost } from "./board-command.ts";
import type { Config } from "./config.ts";
import { checkConfig, runConfig } from "./config-command.ts";
import { runDaemon } from "./daemon.ts";
import { runGc } from "./gc.ts";
import { runInit } from "./init.ts";
import { runInterrupt } from "./interrupt.ts";
import { runLead } from "./lead.ts";
import { runMail } from "./mail.ts";
import { runNew } from "./new.ts";
import { runNotify } from "./notify.ts";
import { runPersona } from "./persona.ts";
import { runRelease } from "./release.ts";
import { runCompact, runProposals, runPropose } from "./proposals.ts";
import { runRead } from "./read.ts";
import { runResume } from "./resume.ts";
import { runSend } from "./send.ts";
import { runService } from "./service.ts";
import { runAttach, runLs, runRm } from "./sessions.ts";
import type { Tmux } from "./tmux.ts";

export interface Context {
  config: Config;
  tmux: Tmux;
  env: NodeJS.ProcessEnv;
  print: (line: string) => void;
  /** Prints to stderr. */
  warn: (line: string) => void;
}

export interface Command {
  name: string;
  args: string;
  summary: string;
  /** The Linear issue that implements the command. Empty if there is none. */
  issue: string;
  /** Absent until the issue is done. */
  run?: (args: string[], context: Context) => Promise<void>;
  /** Runs in place of `run`, before the config is loaded. So it also works if the config is wrong. */
  early?: {
    /** Only for exactly these arguments. Without it, for all. */
    args?: string;
    run: (args: string[], context: EarlyContext) => Promise<void>;
  };
}

/** What a command has without the config. */
export interface EarlyContext extends Pick<Context, "env" | "print"> {
  home: string;
}

async function runWebToken(args: string[], context: Context): Promise<void> {
  await (await import("./web-token.ts")).runWebToken(args, context);
}

// Loaded on demand, because it needs packages that no other command needs.
async function runWeb(args: string[], context: Context): Promise<void> {
  await (await import("./web/command.ts")).runWeb(args, context);
}

export const COMMANDS: Command[] = [
  { name: "init", args: "", summary: "Write the files that a new installation needs, and change no file that is there", issue: "", early: { run: runInit } },
  { name: "new", args: "<domain> <task> [--repo R] [--prompt FILE] [--model M] [--effort LEVEL] [--board B]", summary: "Create a worktree, branch and tmux session with claude", issue: "HAR-64", run: runNew },
  { name: "ls", args: "[<domain>]", summary: "List sessions with status", issue: "HAR-65", run: runLs },
  { name: "attach", args: "<session>", summary: "Attach to a session", issue: "HAR-65", run: runAttach },
  { name: "rm", args: "<session> [--keep-branch]", summary: "Stop a session and remove its worktree", issue: "HAR-65", run: runRm },
  { name: "send", args: "<session> <text|@file>", summary: "Send a prompt to a session", issue: "HAR-66", run: runSend },
  { name: "read", args: "<session> [--last N]", summary: "Print the last answers", issue: "HAR-66", run: runRead },
  { name: "post", args: "[--board B] <text>", summary: "Write to the board that some workers share", issue: "", run: runPost },
  { name: "board", args: "[<board>]", summary: "Print a board, or the list of the boards", issue: "", run: runBoard },
  { name: "persona", args: "show <domain> [--worker]", summary: "Print the system prompt text of a lead or worker", issue: "HAR-70", run: runPersona },
  { name: "hook", args: "<event>", summary: "Update session state (Claude Code hooks call this)", issue: "HAR-67", run: async () => {} },
  { name: "statusline", args: "<directory> <checkout>", summary: "Record the usage limits of Claude (the status line of Claude Code calls this)", issue: "", run: async () => {} },
  { name: "notify", args: "<session>", summary: "Send a Slack ping about a session (the hooks call this)", issue: "HAR-68", run: runNotify },
  { name: "lead", args: "start|stop|restart|handoff|new <domain> [--no-handoff]", summary: "Start, stop or restart the lead of a domain, or replace it with a new conversation", issue: "HAR-72", run: runLead },
  { name: "mail", args: "<domain> <text|@file> [--subject S] [--reply-to ID]", summary: "Send a message to the lead of another domain", issue: "HAR-73", run: runMail },
  { name: "daemon", args: "", summary: "Deliver messages and start queued tasks", issue: "HAR-73", run: runDaemon },
  { name: "config", args: "draft [--new] | check | diff | approve [<id>] | reject", summary: "Draft, check and approve a change of the config and the personas", issue: "", run: runConfig, early: { args: "check", run: (_, { home, print }) => checkConfig(home, print) } },
  { name: "propose", args: "<file>", summary: "Propose a global memory", issue: "HAR-74", run: runPropose },
  { name: "proposals", args: "ls | approve <id> | reject <id>", summary: "Review global memory proposals", issue: "HAR-74", run: runProposals },
  { name: "compact", args: "[<domain>]", summary: "Ask the leads to clean up their memory", issue: "HAR-74", run: runCompact },
  { name: "web", args: "", summary: "Start the web UI", issue: "HAR-76", run: runWeb },
  { name: "web-token", args: "[--status]", summary: "Set the password of the web UI, or a random one", issue: "", run: runWebToken },
  { name: "approve", args: "<session> [allow|always|deny|cancel|<number> [<text|@file>]] [--dialog ID]", summary: "Show or answer a permission prompt or question", issue: "HAR-79", run: runApprove },
  { name: "interrupt", args: "<session>", summary: "Stop the present turn, as Escape does in the terminal", issue: "", run: runInterrupt },
  { name: "pr", args: "<session>", summary: "Push the branch and open a pull request", issue: "HAR-81" },
  { name: "resume", args: "<session> [<text|@file>]", summary: "Start a worker again that has exited", issue: "HAR-82", run: runResume },
  { name: "gc", args: "[--days N] [--dry-run]", summary: "Remove workers that finished N days ago (default 7) and report orphans", issue: "HAR-82", run: runGc },
  { name: "service", args: "install|remove", summary: "Run the daemon and the web UI as services of systemd or launchd", issue: "HAR-82", run: runService },
  { name: "release", args: "<session>", summary: "Give a session back to its lead", issue: "HAR-84", run: runRelease },
];
