import { setTimeout as sleep } from "node:timers/promises";
import type { Context } from "./commands.ts";
import { hash, parseDialog } from "./dialog.ts";
import { OrcError } from "./errors.ts";
import { tryLock } from "./lock.ts";
import { inputBoxText, showsInterruptKey } from "./screen.ts";
import { lockInput } from "./send.ts";
import { findSession, requireRunning, type Session, takeOver } from "./sessions.ts";
import { readState, sessionFiles, updateActivity } from "./state.ts";
import { readSession } from "./transcript.ts";

/** Claude Code stops in about 0.1 s. Hooks of the user can make it slower. */
const TIMEOUT_MS = 5_000;
const POLL_MS = 100;
/**
 * Two Escapes within about 0.5 s open the menu "Rewind" if no turn runs. Also, a message that waited starts a new turn
 * directly after the stop, and a second call for the same turn must not stop that one.
 */
const APART_MS = 1_000;
/**
 * If Claude has not answered yet and the input box is empty, Claude Code takes the prompt out of the conversation and
 * puts it into the box. Several prompts become one text there, and `orc send` refuses. With a text in the box, the
 * prompt stays in the conversation. This text opens no menu and no mode, as "/", "!", "#", "@" and "?" do.
 */
const HOLDER = ".";
const HOLDER_MS = 1_000;

/** orc interrupt <session> */
export async function runInterrupt(args: string[], context: Context): Promise<void> {
  const session = await findSession(context, args);
  await interruptTurn(context, `${session.domain}/${session.name}`);
}

/** Stops the present turn with one Escape, as in the terminal. Presses nothing if no turn runs or if a dialog is open. */
export async function interruptTurn(context: Context, address: string): Promise<void> {
  const { config, tmux, print } = context;
  if (config.scope !== undefined) throw new OrcError("only the user can stop a turn");
  const session = await findSession(context, [address]);
  requireRunning(session);
  const { domain, name } = session;
  const label = `${domain}/${name}`;
  const unlock = await tryLock(config.home, `interrupt-${hash(label)}`);
  if (!unlock) return print(`another call stops the turn of ${label} already`);
  try {
    const pressed = await lockInput(config.home, domain, name, () => stop(context, session));
    if (pressed === undefined) return print(`no turn runs in ${label}, so there is nothing to stop`);
    print(`stopped the turn of ${label}`);
    let isNew = false;
    while (!(isNew = await runsNewTurn(context, session)) && Date.now() < pressed + APART_MS) await sleep(POLL_MS);
    await sleep(Math.max(0, pressed + APART_MS - Date.now()));
    if (isNew) return print("  a message that waited has started a new turn");
    const box = inputBoxText(await tmux.captureScreen(domain, name));
    if (box) print(`  the input box has a text, so \`orc send\` refuses until you send or delete it in the terminal: "${box}"`);
  } finally {
    await unlock();
  }
}

/** Returns the time of the key, or undefined if no turn runs. */
async function stop(context: Context, session: Session): Promise<number | undefined> {
  const { tmux } = context;
  const { domain, name } = session;
  const screen = await tmux.captureScreen(domain, name);
  const box = readBox(session, screen);
  if (!runsTurn(context, session, screen)) return undefined;

  // As with a key in its terminal: the user controls the worker now, so no message of the lead starts it again.
  takeOver(context, session);
  const before = lastWrite(context, session);
  const [pressed, isStopped] = await withHolder(context, session, box === "", async () => {
    // A dialog can have opened in the meantime.
    readBox(session, await tmux.captureScreen(domain, name));
    const pressed = Date.now();
    await tmux.pressKeys(domain, name, ["Escape"]);
    return [pressed, await waitForStop(context, session, before, pressed)] as const;
  });
  // The text in the box hid the key on the screen, so orc can see only now if a compaction has stopped.
  if (!isStopped) await waitForStop(context, session, before, pressed);
  return pressed;
}

/** Returns the text in the input box. Without a box, Escape would do something else. */
function readBox({ domain, name }: Session, screen: string): string {
  const label = `${domain}/${name}`;
  const box = inputBoxText(screen);
  if (box !== undefined) return box;
  if (parseDialog(screen)) throw new OrcError(`${label} shows a dialog, and Escape would answer it (use "orc approve ${label}")`);
  throw new OrcError(`${label} shows no input box, so orc did not press Escape (run "orc attach ${label}")`);
}

/** Runs the action with a text in the input box, if the box is empty. Takes exactly this text out again, also after an error. */
async function withHolder<T>({ tmux, warn }: Context, { domain, name }: Session, isEmpty: boolean, action: () => Promise<T>): Promise<T> {
  if (!isEmpty) return action();
  const waitForBox = async (accept: (box: string | undefined) => boolean, step = async () => {}): Promise<boolean> => {
    for (const deadline = Date.now() + HOLDER_MS; ; await sleep(POLL_MS / 2)) {
      if (accept(inputBoxText(await tmux.captureScreen(domain, name)))) return true;
      if (Date.now() >= deadline) return false;
      await step();
    }
  };
  await tmux.pressKeys(domain, name, [HOLDER]);
  try {
    // Any change is enough: the user can type at the same time, and `action` looks for a dialog.
    await waitForBox((box) => box !== "");
    return await action();
  } finally {
    // In an empty box, one more of this key does nothing.
    const isGone = await waitForBox((box) => box !== HOLDER, () => tmux.pressKeys(domain, name, ["BSpace"]));
    if (!isGone) warn(`orc could not delete its "${HOLDER}" in the input box of ${domain}/${name}. Delete it in the terminal`);
  }
}

/**
 * The screen knows best: with a subagent in the background, the hooks say "working" although the turn is over. After a
 * stop, they say "idle" although a message that waited has started a turn. But a text in the input box hides the key.
 */
function runsTurn({ config, env }: Context, { domain, name, state }: Session, screen: string): boolean {
  if (showsInterruptKey(screen)) return true;
  if (!state) return false;
  const now = readState(sessionFiles(config.home, domain, name).state);
  return now.status === "working" && readSession(env, now).working;
}

/**
 * Returns true if the hook `Interrupt` has written the state, also if it was "idle" before. For `/compact`, and for a
 * turn that ended by itself at that moment, only the screen changes, and this returns false.
 */
async function waitForStop(context: Context, session: Session, before: string | undefined, pressed: number): Promise<boolean> {
  const { domain, name } = session;
  for (let quiet = 0; ; ) {
    if (lastWrite(context, session) !== before && (isIdle(context, session) || hasBegunNext(context, session))) return true;
    const screen = await context.tmux.captureScreen(domain, name);
    quiet = inputBoxText(screen) !== undefined && !runsTurn(context, session, screen) ? quiet + 1 : 0;
    // Claude Code can be between two screens.
    if (quiet === 2) return false;
    if (Date.now() >= pressed + TIMEOUT_MS) throw new OrcError(`${domain}/${name} did not stop within ${TIMEOUT_MS / 1_000} s after Escape (run "orc attach ${domain}/${name}")`);
    await sleep(POLL_MS);
  }
}

/**
 * True if a message that waited has started a turn after the stop. Claude Code runs no hook at its start, so this writes
 * the status. The key on the screen is not enough: it also stands there while other hooks run after the stop. The
 * transcript has the stop, and then the message.
 */
async function runsNewTurn(context: Context, session: Session): Promise<boolean> {
  const { config, tmux, env } = context;
  const { domain, name, state } = session;
  if (!state) return false;
  const file = sessionFiles(config.home, domain, name).state;
  const before = lastWrite(context, session);
  if (!showsInterruptKey(await tmux.captureScreen(domain, name))) return false;
  const now = readState(file);
  if (now.status === "working") return true;
  if (!isIdle(context, session) || !readSession(env, now).working) return false;
  // Not over the end of that turn, or over a question.
  if (lastWrite(context, session) === before) updateActivity(file, { status: "working" });
  return true;
}

/** True if the hook has seen that a prompt that waited begins the next turn. */
function hasBegunNext({ config }: Context, { domain, name, state }: Session): boolean {
  return state !== undefined && readState(sessionFiles(config.home, domain, name).state).fromQueue === true;
}

function isIdle({ config }: Context, { domain, name, state }: Session): boolean {
  if (!state) return false;
  const { status, reason } = readState(sessionFiles(config.home, domain, name).state);
  return status === "waiting" && reason === "idle";
}

/** Another value means that something has written the state since then, such as a hook. */
function lastWrite({ config }: Context, { domain, name, state }: Session): string | undefined {
  return state && readState(sessionFiles(config.home, domain, name).state).write;
}
