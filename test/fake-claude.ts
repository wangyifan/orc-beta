import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A stand-in for Claude Code in the trial on a Mac. It has the input box, takes a paste and Enter, runs the hooks,
 * and writes each prompt to $ORC_HOME/prompts.log. A prompt with "run: <command>" runs the command, as a lead does.
 * The turn of the prompt "hang" ends only with Escape. The transcripts go to $CLAUDE_CONFIG_DIR, so orc can continue a conversation.
 * After each turn, its status line reports invented limits, and its account is invented too.
 */
const args = process.argv.slice(2);
if (args[0] === "agents") {
  // orc asks for the sessions in the background.
  console.log("[]");
  process.exit();
}
if (args.join(" ") === "auth status") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "ada@example.com", orgId: "org-1", planTier: "pro" }));
  process.exit();
}
const { hooks, statusLine } = JSON.parse(readFileSync(args[args.indexOf("--settings") + 1] ?? "", "utf8")) as {
  hooks: Record<string, { hooks: { command: string }[] }[]>;
  statusLine: { command: string };
};
const { ORC_HOME = "", ORC_SESSION = "", CLAUDE_CONFIG_DIR = "" } = process.env;
// Never the directory of the real Claude Code.
if (!CLAUDE_CONFIG_DIR) throw new Error("the stand-in needs CLAUDE_CONFIG_DIR");
const resumed = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : undefined;
const project = join(CLAUDE_CONFIG_DIR, "projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"));
const transcript = join(project, `${resumed ?? randomUUID()}.jsonl`);
mkdirSync(project, { recursive: true });
const RULE = "─".repeat(40);
let box = "";
let input = "";
let answer = "stand-in for Claude Code";
let isHanging = false;

function runHooks(event: string, data: object): void {
  for (const { command } of (hooks[event] ?? []).flatMap((entry) => entry.hooks)) {
    execSync(command, { input: JSON.stringify(data), stdio: ["pipe", "ignore", "ignore"] });
  }
}

function record(type: "user" | "assistant", message: object): void {
  appendFileSync(transcript, `${JSON.stringify({ type, timestamp: new Date().toISOString(), message })}\n`);
}

function reportLimits(): void {
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600;
  const limits = { five_hour: { used_percentage: 12, resets_at: hour + 4 * 3_600 }, seven_day: { used_percentage: 34, resets_at: hour + 90 * 3_600 } };
  execSync(statusLine.command, { input: JSON.stringify({ rate_limits: limits }), stdio: ["pipe", "ignore", "ignore"] });
}

function draw(): void {
  // As in Claude Code, a text in the box hides the key.
  const hint = isHanging && box === "" ? "  esc to interrupt" : "";
  process.stdout.write(`\x1b[2J\x1b[H${ORC_SESSION}: ${answer}\r\n${RULE}\r\n❯\u00a0${box.split(/[\r\n]/)[0]}\r\n${RULE}\r\n${hint}`);
}

function interrupt(): void {
  isHanging = false;
  record("user", { content: [{ type: "text", text: "[Request interrupted by user]" }] });
  runHooks("Interrupt", {});
}

function submit(prompt: string): void {
  runHooks("UserPromptSubmit", { prompt });
  record("user", { content: prompt });
  appendFileSync(join(ORC_HOME, "prompts.log"), `${ORC_SESSION}: ${prompt.replace(/[\r\n]+/g, " | ")}\n`);
  box = "";
  if (prompt === "hang") {
    isHanging = true;
    return draw();
  }
  const command = /run: (.+)/.exec(prompt)?.[1];
  answer = "pong";
  if (command) {
    try {
      answer = execSync(command, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim().replaceAll("\n", "\r\n");
    } catch (error) {
      answer = `error: ${(error as Error).message}`;
    }
  }
  draw();
  record("assistant", { stop_reason: "end_turn", content: [{ type: "text", text: answer }] });
  runHooks("Stop", { last_assistant_message: answer });
  reportLimits();
}

process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8").on("data", (chunk) => {
  input += chunk;
  for (;;) {
    const paste = /^\x1b\[200~([\s\S]*?)\x1b\[201~/.exec(input);
    if (paste) box += paste[1];
    else if (isHanging && input === "\x1b") interrupt();
    // The rest of a paste, or of the start of one, comes later.
    else if (input === "" || input.startsWith("\x1b[200~") || "\x1b[200~".startsWith(input)) break;
    else if (input.startsWith("\r")) submit(box);
    else if (input.startsWith("\x7f")) box = box.slice(0, -1);
    else box += input[0]! >= " " ? input[0] : "";
    input = input.slice(paste?.[0].length ?? 1);
  }
  draw();
});
process.stdout.write("\x1b[?2004h");
draw();
runHooks("SessionStart", { source: resumed ? "resume" : "startup" });
const first = args.indexOf("--");
if (first >= 0) submit(args[first + 1] ?? "");
