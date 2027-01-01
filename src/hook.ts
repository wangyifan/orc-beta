import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { nextDelivery } from "./board.ts";
import { readControl, takeControl, userInstruction } from "./control.ts";
import { tellLead } from "./mailbox.ts";
import { type Activity, type ContextWindow, readState, type Role, sessionFiles, type SessionState, updateActivity } from "./state.ts";
import { firstQuestion, planTitle, toolName } from "./tools.ts";
import { hasJustMoved, hasNextTurn, noteConversation } from "./transcript.ts";
import { shortQuote, splitQuotes } from "./web/quotes.ts";

/** The fields that orc reads from the hook input of Claude Code. */
export interface HookInput {
  transcript_path?: string;
  source?: string;
  reason?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  notification_type?: string;
  message?: string;
  prompt?: string;
  last_assistant_message?: string;
  /** Not `session_crons`, the scheduled prompts: nothing runs until their time, and then a turn begins. */
  background_tasks?: { id?: string; type: string }[];
  /** Only inside a subagent. */
  agent_id?: string;
  /** The model in use. Only in some events, such as PreToolUse and Stop, like `context_window`. */
  model?: string;
  context_window?: { context_window_size?: number };
}

const MAX_MESSAGE = 200;
const MAX_REPORT = 4_000;

/** The hook events that each session needs, with their matchers. */
const HOOK_EVENTS: Record<string, string | undefined> = {
  // Not "compact": that happens in the middle of a turn, and changes no status.
  SessionStart: "startup|resume|clear|fork",
  UserPromptSubmit: undefined,
  PreToolUse: undefined,
  // Runs at once. The Notification for the same prompt comes about six seconds later.
  PermissionRequest: undefined,
  // Runs after the last of several parallel tool calls, so it does not hide a prompt that is still open.
  PostToolBatch: undefined,
  Notification: "permission_prompt|elicitation_dialog|elicitation_url_dialog|idle_prompt",
  Stop: undefined,
  StopFailure: undefined,
  Interrupt: undefined,
  // Only an exit of the user. The daemon finds a session that was killed: the reason is "other", or no hook runs.
  SessionEnd: "logout|prompt_input_exit",
};

/** Only a lead can write memory, so only a lead gets the texts about a compaction. */
const LEAD_HOOK_EVENTS: Record<string, string | undefined> = {
  ...HOOK_EVENTS,
  SessionStart: `${HOOK_EVENTS.SessionStart}|compact`,
  // Runs before each summary: automatic, idle or /compact. It can run more than one time for one compaction,
  // because Claude Code writes a summary early and can discard it.
  PreCompact: undefined,
};

export function hookEvents(role: Role): Record<string, string | undefined> {
  return role === "lead" ? LEAD_HOOK_EVENTS : HOOK_EVENTS;
}

/** Maps a hook event to the activity of the session, or undefined if nothing changes. */
export function activityOf(event: string, input: HookInput, current: Activity): Activity | undefined {
  switch (event) {
    case "PreCompact":
      return undefined;
    case "SessionStart":
      if (input.source === "compact") return undefined;
      // After a move to the background, the turn goes on, and a worker that is done stays done.
      if (input.source === "fork" && current.status !== "starting" && current.status !== "exited") return undefined;
      // The tasks go on after /clear, in the same process. Another start is a new process, or another conversation.
      return { status: "waiting", reason: "idle", backgroundTaskIds: input.source === "clear" ? current.backgroundTaskIds : undefined };
    case "Interrupt":
      return { status: "waiting", reason: "idle" };
    case "UserPromptSubmit":
    case "PostToolBatch":
      return { status: "working" };
    case "PreToolUse":
      return { status: "working", tool: input.tool_name };
    case "PermissionRequest":
      if (input.tool_name === "AskUserQuestion") {
        return { status: "waiting", reason: "input", message: firstLine(firstQuestion(input.tool_input ?? {})) };
      }
      return { status: "waiting", reason: "permission", message: describeRequest(input) };
    case "Notification":
      return notificationActivity(input, current);
    case "Stop":
      // Claude continues by itself when these finish. A background shell can be a server that never ends.
      if (input.background_tasks?.some(({ type }) => type === "subagent" || type === "workflow")) return undefined;
      return { status: "done", message: firstLine(input.last_assistant_message), backgroundTaskIds: taskIds(input) };
    case "StopFailure":
      return { status: "waiting", reason: "error", message: firstLine(input.last_assistant_message) };
    case "SessionEnd":
      // Sessions of an older version of orc also run the hook for "other".
      if (input.reason === "other") return undefined;
      return input.transcript_path !== undefined && hasJustMoved(input.transcript_path) ? undefined : { status: "exited" };
    default:
      throw new Error(`unknown hook event "${event}"`);
  }
}

/** Claude Code then begins the next turn with the prompts that waited, and runs no hook for it. */
function endsTurn(event: string): boolean {
  return event === "Stop" || event === "StopFailure" || event === "Interrupt";
}

function taskIds({ background_tasks: tasks = [] }: HookInput): string[] | undefined {
  const ids = tasks.flatMap(({ id }) => (typeof id === "string" ? [id] : []));
  return ids.length > 0 ? ids : undefined;
}

/** A subagent can have another model than the session, with another window. */
function windowOf({ agent_id: agent, model, context_window: window }: HookInput): ContextWindow | undefined {
  const size = window?.context_window_size;
  return agent === undefined && typeof model === "string" && typeof size === "number" && size > 0 ? { model, size } : undefined;
}

function notificationActivity(input: HookInput, current: Activity): Activity | undefined {
  if (input.notification_type === "idle_prompt") {
    // Comes 60 s after the end of a turn. "done" and "error" say more than "idle".
    return current.status === "working" ? { status: "waiting", reason: "idle" } : undefined;
  }
  // PermissionRequest came first and knows the command or the question.
  if (current.status === "waiting" && current.reason !== "idle") return undefined;
  const reason = input.notification_type === "permission_prompt" ? "permission" : "input";
  return { status: "waiting", reason, message: firstLine(input.message) };
}

function describeRequest({ tool_name: tool = "a tool", tool_input: toolInput = {} }: HookInput): string {
  if (tool === "ExitPlanMode") {
    const title = planTitle(toolInput.plan);
    return title === undefined ? "Approve the plan" : `Approve the plan: ${title}`;
  }
  const name = toolName(tool);
  const detail = toolInput.command ?? toolInput.file_path ?? toolInput.url;
  return firstLine(typeof detail === "string" ? `${name}: ${detail}` : name) ?? name;
}

function firstLine(text: string | undefined): string | undefined {
  const line = text?.trim().split("\n")[0] ?? "";
  if (line === "") return undefined;
  return line.length <= MAX_MESSAGE ? line : `${line.slice(0, MAX_MESSAGE - 1)}…`;
}

/**
 * orc hook <event>, which Claude Code runs with the hook input on stdin.
 * It never throws, because Claude Code reads the exit code. What it prints becomes context for Claude,
 * or for PreCompact a part of the instructions for the summary.
 */
export function runHook(
  event: string,
  readInput: () => string,
  env: NodeJS.ProcessEnv,
  print: (text: string) => void = () => {},
): SessionState | undefined {
  const { ORC_HOME: home, ORC_DOMAIN: domain, ORC_SESSION: session } = env;
  if (!home || !domain || !session) return undefined; // Not a session of orc, so there is no log either.
  try {
    const files = sessionFiles(home, domain, session);
    const file = files.state;
    const input: HookInput = JSON.parse(readInput());
    const current = readState(file);
    const activity = activityOf(event, input, current);
    const changed = activity && updateActivity(file, activity, windowOf(input));
    if (current.role === "lead") printMemoryText(event, input, print);
    if (current.role === "worker") {
      if (event === "UserPromptSubmit") noteInstruction(home, domain, session, input.prompt ?? "", print);
      if (changed) reportToLead(home, domain, session, changed, input);
      if (changed?.status === "exited" && current.status !== "done") reportExit(home, domain, session);
    }
    const pid = Number(env.CLAUDE_PID) || undefined;
    noteConversation(files, { event, source: input.source, pid }, input.transcript_path);
    // After the report: the turn has its result, but the session is not free. The daemon and the page must not see a free one.
    if (activity && endsTurn(event) && input.transcript_path !== undefined && hasNextTurn(input.transcript_path, files.starts, event === "Interrupt")) {
      updateActivity(file, { status: "working", fromQueue: true });
    }
    // Last, so that a problem with the board stops nothing else. After noteInstruction, which can give the control to the user.
    if (current.role === "worker" && current.board !== undefined) printPosts(home, domain, session, current.board, event, input, print);
    return changed;
  } catch (error) {
    logHookError(home, `${event} ${domain}/${session}: ${(error as Error).message}`);
    return undefined;
  }
}

/** Claude Code adds this to the instructions for the summary. Claude cannot use a tool there. */
const SUMMARY_INSTRUCTION = `Add a section "Facts for the memory" to the summary: each lasting fact of this conversation that is
not in the memory of your domain yet. That is a decision of the user (in the exact words, with the reason), a trap, or the
reason behind something unusual. Not the progress of tasks. If there is none, write "none".
You save these facts right after the compaction, without a new request.`;

/** Claude reads this right after the compaction, before it goes on. */
const SAVE_FACTS = `[orc] Claude Code has compacted this conversation. Your next step, before you answer or go on with your work:
save its lasting facts that are not in your memory yet, by the rules under "Memory" in your persona. See "Facts for the memory"
in the summary, and the messages after it. If there are none, do nothing. Do it silently: your answer and its "done:" line say
nothing about the compaction, this message or the saved facts.`;

/** A compaction loses details, and a lead that is busy does not think of its memory. */
function printMemoryText(event: string, { source }: HookInput, print: (text: string) => void): void {
  if (event === "PreCompact") print(SUMMARY_INSTRUCTION);
  if (event === "SessionStart" && source === "compact") print(SAVE_FACTS);
}

const TYPED_PROMPT = `[from: user] The user typed this prompt in your session.
It wins over the task and the messages of your lead. Name it in your next summary.`;

/** An instruction of the user gives the control to the user, and the lead gets a copy. */
function noteInstruction(home: string, domain: string, session: string, prompt: string, print: (text: string) => void): void {
  const instruction = userInstruction(prompt);
  if (!instruction) return;
  takeControl(home, domain, session, true);
  const label = `${domain}/${session}`;
  tellLead(home, domain, { subject: `the user wrote to ${label}`, body: copyOf(instruction.text, label), quiet: true });
  if (instruction.typed) print(TYPED_PROMPT);
}

/** The words of the user come first, so that no long quote cuts them off. The lead only needs to know what they are about. */
function copyOf(instruction: string, label: string): string {
  const { quotes, text } = splitQuotes(instruction);
  if (quotes.length === 0) return shorten(text, label);
  const names = { agent: label, user: "the user", lead: "you", orc: "orc" };
  const list = quotes.map(shortQuote).map(({ from, time, text }) => `- ${names[from]}, ${time}: "${text}"`);
  return [shorten(text, label), "", "The user quoted these earlier messages:", ...list].join("\n");
}

/**
 * Gives the new posts of the board to Claude, also in the middle of a turn. A subagent also runs the hooks, but it is not
 * the one that has to know them.
 */
function printPosts(home: string, domain: string, session: string, board: string, event: string, input: HookInput, print: (text: string) => void): void {
  if ((event !== "PostToolBatch" && event !== "UserPromptSubmit") || input.agent_id !== undefined) return;
  try {
    const delivery = nextDelivery(home, domain, session, board);
    if (!delivery) return;
    const { text, confirm } = delivery;
    // At the start of a turn, plain text is context for Claude too, and the line about a typed prompt can stand before it.
    if (text !== undefined) print(event === "UserPromptSubmit" ? text : JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));
    confirm();
  } catch (error) {
    logHookError(home, `${event} ${domain}/${session}: board ${board}: ${(error as Error).message}`);
  }
}

/** Only the user can answer a permission prompt or a question, so the lead does not hear of those. */
function reportToLead(home: string, domain: string, session: string, { status, reason }: Activity, input: HookInput): void {
  if (status !== "done" && reason !== "error") return;
  const label = `${domain}/${session}`;
  tellLead(home, domain, {
    subject: `${label} ${status === "done" ? "is done" : "stopped with an error"}`,
    body: shorten(input.last_assistant_message?.trim() || "(no text)", label),
    // The lead gets a summary after the release. Until then it has nothing to do.
    quiet: readControl(home, domain, session)?.spoke,
  });
}

function reportExit(home: string, domain: string, session: string): void {
  const label = `${domain}/${session}`;
  const body = `The worktree is still there. Ask the user before you continue it with "orc resume ${label}".`;
  tellLead(home, domain, { subject: `the user closed ${label} before it was done`, body });
}

function shorten(text: string, label: string): string {
  return text.length <= MAX_REPORT ? text : `${text.slice(0, MAX_REPORT)}\n(cut, run "orc read ${label}")`;
}

/** True if a person has to look at the session. */
export function needsAttention({ status, reason }: Activity): boolean {
  return status === "done" || (status === "waiting" && reason !== "idle");
}

export function hookLog(home: string): string {
  mkdirSync(join(home, "logs"), { recursive: true });
  return join(home, "logs", "hooks.log");
}

export function logHookError(home: string, message: string): void {
  try {
    appendFileSync(hookLog(home), `${new Date().toISOString()} ${message}\n`);
  } catch {
    // Nothing is left to report to.
  }
}
