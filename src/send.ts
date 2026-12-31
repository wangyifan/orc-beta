import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import type { Context } from "./commands.ts";
import { readControl, TAGS, takeControl } from "./control.ts";
import { warnWithoutDaemon } from "./daemon-status.ts";
import { hash } from "./dialog.ts";
import { OrcError, UsageError } from "./errors.ts";
import { withLock } from "./lock.ts";
import { putMessage, readMessages } from "./mailbox.ts";
import { asksUser, readPresent } from "./present.ts";
import { inputBoxText } from "./screen.ts";
import { findSession, requireRunning, type Session } from "./sessions.ts";
import { LEAD } from "./state.ts";
import type { Tmux } from "./tmux.ts";
import { readSession } from "./transcript.ts";

// Long enough for claude to start, because `orc send` can follow `orc new` directly.
const TIMEOUT_MS = 10_000;
const TRANSCRIPT_TIMEOUT_MS = 2_000;
const POLL_MS = 100;
/** Not a text with more lines or a very long one: Claude Code can take such a paste for a prompt. */
const RENAME = /^\/rename( .{0,200})?$/;

/** The text is in the input box, but Claude did not get it. */
export class StuckTextError extends OrcError {}

/** orc send <session> <text|@file> */
export async function runSend(args: string[], context: Context): Promise<void> {
  // No parseArgs: there are no options, and the text can start with "-".
  const [address, input, ...rest] = args;
  if (address === undefined || input === undefined) throw new UsageError("expected <session> and <text|@file>");
  if (rest.length > 0) throw new UsageError("put the text in quotes");
  await sendPrompt(context, address, readTextArgument(input));
}

/** Sends a prompt of the user or of a lead to a session. */
export async function sendPrompt(context: Context, address: string, text: string): Promise<void> {
  checkText(text);
  if (context.config.scope !== undefined && context.env.ORC_SESSION !== LEAD) throw new OrcError("only a lead can send a prompt");

  const session = await findSession(context, [address]);
  requireRunning(session);
  const { domain, name, state } = session;
  const { home, scope } = context.config;
  if (state?.role === "worker") {
    if (scope === undefined) {
      // A new name is no instruction, so the lead keeps the worker.
      if (!RENAME.test(text)) takeControl(home, domain, name);
    } else if (mustWait(context, session)) return holdText(context, session, text);
  }
  if (text.includes("\t")) context.warn("Claude Code replaces tabs in pasted text with spaces");
  const answersBefore = state ? readSession(context.env, state).answers.length : 0;
  // A lead knows without a tag that its prompts come from the user. A command must start with "/".
  const tag = state?.role === "worker" && !text.startsWith("/") ? `${scope === undefined ? TAGS.user : TAGS.lead} ` : "";
  await lockInput(home, domain, name, () => sendText(context.tmux, domain, name, tag + text));
  if (!state || !(await opensQuestion(context, session, answersBefore))) return context.print(`sent to ${domain}/${name}`);
  context.print(`sent, but ${domain}/${name} now asks the user a question`);
  context.print("  only the user can answer it. Claude can still get your text after that, so look at `orc ls` before you send it again");
}

/** The text of a lead waits while the user controls the worker, and behind older texts that wait. */
function mustWait({ config: { home } }: Context, { domain, name }: Session): boolean {
  return readControl(home, domain, name) !== undefined || readMessages(home, domain, name).length > 0;
}

async function holdText(context: Context, { domain, name }: Session, text: string): Promise<void> {
  const label = `${domain}/${name}`;
  if (text.startsWith("/")) throw new OrcError(`the user controls ${label} now, so a command cannot run there`);
  putMessage(context.config.home, domain, name, { from: "lead", body: text });
  context.print(`held for ${label}: the user works in this session, and the user's instructions win over yours`);
  context.print("  orc delivers your text after the release, and you get a summary of what changed");
  await warnWithoutDaemon(context);
}

/**
 * Claude Code writes the prompt to the transcript a moment after Enter. Without this wait, a direct
 * `orc read` prints the previous answer as if it were the new one. Commands such as /model are
 * never answered, so the end of the wait is not an error.
 * Returns true if Claude Code asks the user something instead, for example after a change of the account.
 */
async function opensQuestion(context: Context, session: Session, answersBefore: number): Promise<boolean> {
  const deadline = Date.now() + TRANSCRIPT_TIMEOUT_MS;
  for (;;) {
    const { answers, working } = session.state ? readSession(context.env, session.state) : { answers: [], working: false };
    const present = await readPresent(context, session);
    // After an answer in a terminal, the state can still say "permission" without a dialog.
    if (asksUser(present) && present.dialog) return true;
    if (working || answers.length !== answersBefore || Date.now() >= deadline) return false;
    await sleep(POLL_MS);
  }
}

/** Runs what changes the input box of a session. `orc interrupt` has a character there for a moment, which a text must not meet. */
export function lockInput<T>(home: string, domain: string, session: string, action: () => Promise<T>): Promise<T> {
  return withLock(home, `input-${hash(`${domain}/${session}`)}`, action);
}

/**
 * Pastes the text into the input box, then presses Enter. Each step waits for the screen, because
 * Enter at the wrong time answers a dialog: in the folder trust dialog it selects "No, exit".
 */
export async function sendText(tmux: Tmux, domain: string, session: string, text: string, timeout = TIMEOUT_MS): Promise<void> {
  const label = `${domain}/${session}`;
  const waitForBox = async (accept: (box: string | undefined) => boolean): Promise<string | undefined> => {
    const deadline = Date.now() + timeout;
    for (;;) {
      const box = inputBoxText(await tmux.captureScreen(domain, session));
      if (accept(box) || Date.now() >= deadline) return box;
      await sleep(POLL_MS);
    }
  };

  const before = await waitForBox((box) => box !== undefined);
  if (before === undefined) {
    throw new OrcError(`${label} shows no input box, so it probably waits at a dialog (run "orc attach ${label}")`);
  }
  if (before !== "") throw new OrcError(`the input box of ${label} already has text: "${before}"`);

  await tmux.paste(domain, session, text);
  if (!(await waitForBox((box) => Boolean(box)))) {
    throw new OrcError(`${label} did not take the text, so orc did not press Enter (run "orc attach ${label}")`);
  }
  await tmux.pressKeys(domain, session, ["Enter"]);
  // A missing box is fine: the prompt can open a dialog at once.
  if (await waitForBox((box) => !box)) {
    throw new StuckTextError(`the text is in the input box of ${label}, but Enter did not send it (run "orc attach ${label}")`);
  }
}

export function checkText(text: string): void {
  checkPaste(text);
  // In shell mode the command runs at once, without the permission checks of Claude Code.
  if (text.startsWith("!")) throw new OrcError('the text starts with "!", which is shell mode in Claude Code');
}

/** Checks a text for any text field. In the input box, some first letters also have a meaning. */
export function checkPaste(text: string): void {
  if (text.trim() === "") throw new OrcError("the text is empty");
  // An escape sequence could end the bracketed paste, and the rest would count as typed keys.
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text)) throw new OrcError("the text contains control characters");
}

/** Reads <text|@file>. */
export function readTextArgument(input: string): string {
  return cleanText(input.startsWith("@") ? readText(input.slice(1)) : input);
}

export function cleanText(text: string): string {
  return text.replace(/\r\n/g, "\n").trimEnd();
}

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    throw new OrcError(`cannot read the text: ${(error as Error).message}`);
  }
}
