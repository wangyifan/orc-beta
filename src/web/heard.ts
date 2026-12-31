/** What brought a session into its present state. A hook gives a time, and the screen gives a question. */
export interface SessionEvent {
  /** ISO 8601 time. Absent if only the screen shows the question. */
  changed?: string | undefined;
  /** The same for each size of the window. Absent if there is no question, or if orc cannot read it. */
  topic?: string | undefined;
}

interface Memory extends SessionEvent {
  /** True if only the screen showed the question. */
  isFromScreen?: boolean;
  /** When the question went away. */
  gone?: number | undefined;
}

/** The screen can lose a question for a moment, for example while Claude Code draws it again in another size. */
const GONE_MS = 3_000;

/** Remembers the last events of each session, so that the user hears of each one once. The page and the daemon use it. */
export class Heard {
  private readonly sessions = new Map<string, Memory>();

  /** Notes the event. Returns true if it is not the one from before. */
  isNew(id: string, { changed, topic }: SessionEvent, now = Date.now()): boolean {
    const before = this.sessions.get(id) ?? {};
    const isBack = before.gone !== undefined && now - before.gone >= GONE_MS;
    // The same question can come first from the screen and then from a hook, or the other way round. Two hooks are two questions.
    const isSameQuestion = topic !== undefined && topic === before.topic && (changed === undefined || before.isFromScreen === true) && !isBack;
    const isSameChange = changed !== undefined && changed === before.changed;
    if (topic === undefined) this.sessions.set(id, { ...before, changed, gone: before.gone ?? now });
    else this.sessions.set(id, { changed: changed ?? before.changed, topic, isFromScreen: changed === undefined });
    return !isSameChange && !isSameQuestion;
  }

  /** Notes that nothing happened that the user has to hear of. */
  rest(id: string, now = Date.now()): void {
    const before = this.sessions.get(id);
    if (before) before.gone ??= now;
  }
}
