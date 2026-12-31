import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { Context } from "./commands.ts";
import { type Dialog, fieldBelowTop, hash, isSameQuestion, parseDialog } from "./dialog.ts";
import { OrcError, UsageError } from "./errors.ts";
import { withLock } from "./lock.ts";
import { withPlan } from "./plan.ts";
import { checkPaste, readTextArgument } from "./send.ts";
import { findSession, requireRunning } from "./sessions.ts";
import { readState, sessionFiles, type SessionState, updateActivity } from "./state.ts";
import type { Tmux } from "./tmux.ts";

const TIMEOUT_MS = 3_000;
const POLL_MS = 100;
/**
 * Each Ctrl+U deletes to the start of a line, or the line break before it. Ctrl+K does the same in the other direction.
 * Claude Code takes 64 or more keys at once for a paste, and puts them into the text.
 */
const CLEAR_KEYS = [...Array<string>(20).fill("C-u"), ...Array<string>(20).fill("C-k")];

/** The words for the usual options of a permission prompt. Other options have only their number. */
const CHOICES: Record<string, RegExp> = {
  allow: /^Yes$/,
  always: /^Yes, (and don['’]t ask again|and always allow|and switch to accept edits|allow all)/,
  deny: /^No\b/,
};

/** orc approve <session> [allow|always|deny|cancel|<number> [<text|@file>]] [--dialog ID] */
export async function runApprove(args: string[], context: Context): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { dialog: { type: "string" } } });
  const [address, choice, input, ...rest] = positionals;
  if (address === undefined || rest.length > 0) throw new UsageError("expected <session>, and at most one <choice> and one <text|@file>");
  await answerDialog(context, address, { choice, text: input === undefined ? undefined : readTextArgument(input), id: values.dialog });
}

export interface Answer {
  /** Without a choice, orc only prints the dialog. */
  choice?: string | undefined;
  /** For an option that is a text field. */
  text?: string | undefined;
  /** The dialog that the user saw. */
  id?: string | undefined;
}

export async function answerDialog(context: Context, address: string, { choice, text, id }: Answer): Promise<void> {
  const { config, tmux, env, print } = context;
  // A lead must not grant its workers what the user did not grant.
  if (config.scope !== undefined) throw new OrcError("only the user can answer a dialog");
  if (text !== undefined) checkPaste(text);
  const session = await findSession(context, [address]);
  requireRunning(session);
  const { domain, name, state } = session;
  const label = `${domain}/${name}`;
  const pane = { tmux, domain, session: name };

  const find = async (): Promise<[shown: Dialog, full: Dialog]> => {
    const dialog = await readDialog(tmux, domain, name);
    if (!dialog) throw new OrcError(`${label} shows no dialog that orc can read (run "orc attach ${label}")`);
    return [dialog, withPlan(env, state, dialog)];
  };
  if (choice === undefined) return printDialog((await find())[1], print);

  // Two answers at the same time could mix their texts in one field.
  const next = await withLock(config.home, `answer-${hash(label)}`, async () => {
    const [dialog, full] = await find();
    // The user can answer in a terminal while the web page still shows the old dialog.
    if (id !== undefined && id !== full.id) throw new OrcError(`${label} shows another dialog now, so orc did not answer it`);
    // In the question about another account, "esc to exit" ends the session.
    if (choice === "cancel" && dialog.escape === "exit") throw new OrcError("Escape would end this session. Choose an option, or use the terminal");
    if (choice === "cancel" && text !== undefined) throw new OrcError('"cancel" takes no text');
    if (choice === "cancel") {
      await tmux.pressKeys(domain, name, ["Escape"]);
      return waitForChange(pane, dialog);
    }
    const index = findOption(dialog, choice, text);
    if (text === undefined) return waitForChange(pane, await select(pane, dialog, index));
    return sendAnswer(pane, dialog, index, text);
  });
  if (!next && state) markWorking(sessionFiles(config.home, domain, name).state, state);
  print(next ? `answered ${label}, which now shows another dialog` : `answered ${label}`);
}

interface Pane {
  tmux: Tmux;
  domain: string;
  session: string;
}

export async function readDialog(tmux: Tmux, domain: string, session: string): Promise<Dialog | undefined> {
  return parseDialog(await tmux.captureScreen(domain, session));
}

function findOption({ options }: Dialog, choice: string, text: string | undefined): number {
  const pattern = Object.hasOwn(CHOICES, choice) ? CHOICES[choice] : undefined;
  const index = pattern ? options.findIndex(({ label }) => pattern.test(label)) : /^\d+$/.test(choice) ? Number(choice) - 1 : -1;
  const option = options[index];
  if (!option) {
    const known = options.map(({ label }, i) => `\n  ${i + 1}. ${label}`).join("");
    throw new OrcError(`the dialog has no option "${choice}". It has:${known}`);
  }
  if (option.typed && text === undefined) throw new OrcError(`this option needs a text: orc approve <session> ${index + 1} "<text>"`);
  if (!option.typed && text !== undefined) throw new OrcError(`option ${index + 1} takes no text`);
  return index;
}

/**
 * Selects an option with its number key. Options without a number need the cursor. Returns the dialog as it was
 * directly before the last key.
 */
async function select(pane: Pane, dialog: Dialog, index: number): Promise<Dialog> {
  const { tmux, domain, session } = pane;
  const key = dialog.options[index]?.key;
  let now = dialog;
  // Claude Code sends the text of the field with each other answer, also with "Yes". With a box, the text is an answer itself.
  const field = dialog.options.findIndex(({ typed }) => typed);
  if (dialog.typed !== undefined && !dialog.options[field]?.label.startsWith("[")) now = await clearField(pane, await moveTo(pane, now, field));
  // In a field, a number is a part of the text.
  if (key === undefined || now.inField) now = await moveTo(pane, now, index);
  await tmux.pressKeys(domain, session, [key ?? "Enter"]);
  return now;
}

/** Moves the cursor to an option. A number would do more: in a field with a text, it sends the text. */
async function moveTo({ tmux, domain, session }: Pane, dialog: Dialog, index: number): Promise<Dialog> {
  const steps = index - dialog.cursor;
  if (steps !== 0) await tmux.pressKeys(domain, session, Array(Math.abs(steps)).fill(steps > 0 ? "Down" : "Up"));
  const deadline = Date.now() + TIMEOUT_MS;
  for (;;) {
    const now = await readDialog(tmux, domain, session);
    if (now && isSameQuestion(dialog, now) && now.cursor === index) return now;
    // Enter on another option could be the opposite of the choice.
    if ((now && !isSameQuestion(dialog, now)) || Date.now() >= deadline) throw new OrcError("the cursor did not reach the option, so orc did not answer");
    await sleep(POLL_MS);
  }
}

/** Writes the text into the field of an option, and sends it when the screen shows all of it. */
async function sendAnswer(pane: Pane, dialog: Dialog, index: number, text: string): Promise<Dialog | undefined> {
  const { tmux, domain, session } = pane;
  const label = `${domain}/${session}`;
  const waitForText = async (isThere: boolean): Promise<boolean> => {
    const deadline = Date.now() + TIMEOUT_MS;
    for (let looks = 0; ; ) {
      looks = holds(await tmux.captureScreen(domain, session), dialog, text) === isThere ? looks + 1 : 0;
      // Claude Code can be between two screens.
      if (looks === 2) return true;
      if (Date.now() >= deadline) return false;
      await sleep(POLL_MS);
    }
  };

  const field = await clearField(pane, await moveTo(pane, dialog, index));
  await tmux.paste(domain, session, text);
  let problem = "did not take the text, so orc did not send it";
  if (await waitForText(true)) {
    await tmux.pressKeys(domain, session, ["Enter"]);
    if (await waitForText(false)) return readDialog(tmux, domain, session);
    problem = "did not send the text";
  }
  // The rest of a text would go out with the next answer.
  const isClear = await clearField(pane, field).then(() => true, () => false);
  throw new OrcError(`${label} ${problem}${isClear ? "" : ". The text can still be in the field of the terminal, and orc deletes it before the next answer"}`);
}

/** True if the text field with the cursor has exactly this text. The screen breaks lines, so only the letters and the digits count. */
function holds(screen: string, dialog: Dialog, text: string): boolean {
  const lettersIn = (value: string) => value.replace(/[^\p{L}\p{N}]/gu, "");
  const now = parseDialog(screen);
  if (now) return isSameQuestion(dialog, now) && now.inField && now.typed !== undefined && lettersIn(now.typed) === lettersIn(text);
  const visible = fieldBelowTop(screen);
  return visible !== undefined && lettersIn(visible) !== "" && lettersIn(text).endsWith(lettersIn(visible));
}

/** Deletes the text in the field that has the cursor. Returns the dialog with the empty field. */
async function clearField({ tmux, domain, session }: Pane, dialog: Dialog): Promise<Dialog> {
  // A text with hundreds of lines needs many rounds, and each one changes the screen.
  let deadline = Date.now() + TIMEOUT_MS;
  for (let before = ""; ; ) {
    const screen = await tmux.captureScreen(domain, session);
    if (screen !== before) deadline = Date.now() + TIMEOUT_MS;
    before = screen;
    const now = parseDialog(screen);
    if (now && (!isSameQuestion(dialog, now) || !now.inField)) throw new OrcError("the question changed, so orc did not answer it");
    if (now && now.typed === undefined) return now;
    if ((!now && fieldBelowTop(screen) === undefined) || Date.now() >= deadline) {
      throw new OrcError("the text field has a text that orc cannot delete, so orc did not answer. Use the terminal");
    }
    await tmux.pressKeys(domain, session, CLEAR_KEYS);
    await sleep(POLL_MS);
  }
}

async function waitForChange({ tmux, domain, session }: Pane, dialog: Dialog): Promise<Dialog | undefined> {
  const deadline = Date.now() + TIMEOUT_MS;
  let gone = 0;
  for (;;) {
    // The session can end, for example after "No, exit".
    if (!(await tmux.listSessions(domain)).includes(session)) return undefined;
    const now = await readDialog(tmux, domain, session);
    // Two looks, because one can come between two dialogs.
    gone = now ? 0 : gone + 1;
    if (gone === 2 || (now && now.id !== dialog.id)) return now;
    if (Date.now() >= deadline) throw new OrcError(`${domain}/${session} still shows the same dialog (run "orc attach ${domain}/${session}")`);
    await sleep(POLL_MS);
  }
}

/** Claude Code runs no hook between the answer and the end of the tool, which can take minutes. */
function markWorking(file: string, before: SessionState): void {
  const now = readState(file);
  const isSame = now.changed === before.changed && now.message === before.message;
  if (isSame && now.status === "waiting" && (now.reason === "permission" || now.reason === "input")) updateActivity(file, { status: "working" });
}

function printDialog({ text, options, plan, cut }: Dialog, print: (line: string) => void): void {
  if (plan && cut) print("(The start of this plan does not fit on its screen.)\n");
  print(`${text}\n`);
  for (const [i, { label, detail }] of options.entries()) print(`${i + 1}. ${label}${detail === undefined ? "" : ` (${detail})`}`);
}
