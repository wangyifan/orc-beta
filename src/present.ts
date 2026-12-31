import { setTimeout as sleep } from "node:timers/promises";
import type { Context } from "./commands.ts";
import { type Dialog, parseDialog, titleOf } from "./dialog.ts";
import { withPlan } from "./plan.ts";
import type { Session } from "./sessions.ts";
import { type Activity, readStates, type Status } from "./state.ts";
import { runningTasks } from "./transcript.ts";

/** A dialog that stays shorter than this needs nobody. The hook of a dialog comes up to 25 ms after it, so it also has run by then. */
const CONFIRM_MS = 200;

/** What a session does now. */
export interface Present extends Omit<Activity, "status" | "backgroundTaskIds"> {
  /** "running" is a tmux session that orc did not create. */
  status: Status | "running";
  /** ISO 8601 time of the last change that a hook wrote. Absent if only the screen shows that the session waits for the user. */
  changed?: string | undefined;
  /** The number of background tasks that still run, although the turn is over. Absent if there are none. */
  backgroundTasks?: number | undefined;
  /** The dialog on the screen of a session that waits for the user. Absent if orc cannot read it. */
  dialog?: Dialog | undefined;
}

type Reader = Pick<Context, "config" | "tmux" | "env">;

/**
 * The only place that decides if a session waits for the user. The hooks write the status, but Claude Code shows some
 * questions without a hook. So an open question on the screen wins over the state file. Nothing is stored: without the
 * question, the status of the hooks counts again.
 */
export async function readPresents(context: Reader, sessions: Session[]): Promise<Present[]> {
  const presents = await readScreens(context, sessions);
  return presents.map((present, i) => {
    const state = sessions[i]?.state;
    if (present.dialog) return { ...present, dialog: withPlan(context.env, state, present.dialog) };
    const isOver = present.status === "done" || (present.status === "waiting" && present.reason === "idle");
    const backgroundTasks = isOver && state ? runningTasks(context.env, state) : 0;
    return backgroundTasks > 0 ? { ...present, backgroundTasks } : present;
  });
}

async function readScreens(context: Reader, sessions: Session[]): Promise<Present[]> {
  const first = await readDialogs(context, sessions);
  const isUnknown = (session: Session, i: number) => first[i]?.isQuestion === true && !asksUser(fromHooks(session));
  const unknown = sessions.filter(isUnknown);
  if (unknown.length === 0) return sessions.map((session, i) => withDialog(fromHooks(session), first[i]));

  await sleep(CONFIRM_MS);
  const second = await readDialogs(context, unknown);
  return sessions.map((session, i) => {
    if (!isUnknown(session, i)) return withDialog(fromHooks(session), first[i]);
    // Read again, because the hook can have run in the meantime.
    const state = readStates(context.config.home, session.domain).get(session.name);
    const present = fromHooks({ ...session, state });
    const dialog = second[unknown.indexOf(session)];
    if (asksUser(present)) return withDialog(present, dialog);
    if (!dialog?.isQuestion || dialog.topic !== first[i]?.topic) return present;
    return { status: "waiting", reason: "input", message: titleOf(dialog), dialog };
  });
}

export async function readPresent(context: Reader, session: Session): Promise<Present> {
  const [present] = await readPresents(context, [session]);
  return present ?? fromHooks(session);
}

/** True if only the user can bring the session on. */
export function asksUser({ status, reason }: Pick<Present, "status" | "reason">): boolean {
  return status === "waiting" && (reason === "permission" || reason === "input");
}

/** tmux knows best if a session runs: a killed claude runs no hook. */
function fromHooks({ running, state }: Session): Present {
  const status = running ? (state?.status ?? "running") : state?.status === "queued" ? "queued" : "exited";
  const { reason, tool, message, changed } = state ?? {};
  // The rest of the activity is old if claude does not run any more.
  return status === state?.status ? { status, reason, tool, message, changed } : { status, changed };
}

function withDialog(present: Present, dialog: Dialog | undefined): Present {
  return asksUser(present) ? { ...present, dialog } : present;
}

/** Reads the dialogs of all sessions that run claude, with one tmux command per domain. */
async function readDialogs({ tmux }: Reader, sessions: Session[]): Promise<(Dialog | undefined)[]> {
  const isClaude = ({ running, state }: Session) => running && state !== undefined;
  const domains = [...new Set(sessions.filter(isClaude).map(({ domain }) => domain))];
  const screens = new Map(
    await Promise.all(
      domains.map(async (domain) => {
        const names = sessions.filter((session) => session.domain === domain && isClaude(session)).map(({ name }) => name);
        return [domain, await tmux.captureScreens(domain, names)] as const;
      }),
    ),
  );
  return sessions.map(({ domain, name }) => parseDialog(screens.get(domain)?.get(name) ?? ""));
}
