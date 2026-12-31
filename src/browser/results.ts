import type { Overview, SessionView } from "../web/api.ts";
import { isQuiet, sessionsOf } from "./status.ts";

/** Is there if this browser has shown orc before. */
const KNOWN = "read";
const keyOf = (id: string) => `read:${id}`;

/**
 * Remembers in `localStorage` which results the user has read, so that all tabs of the browser agree. Each session has its
 * own key with the time of the last result, because two tabs that write one list would lose changes. `seen` is the
 * session in front of the user. Call it only with a new overview: an old one does not have the newest sessions.
 */
export function noteResults({ domains }: Overview, seen: string | undefined): void {
  const sessions = sessionsOf(domains);
  // Otherwise everything would be new in a new browser.
  const isFirst = localStorage.getItem(KNOWN) === null;
  for (const session of sessions) {
    const { id, result } = session;
    if (result && (isFirst || id === seen) && isNew(session)) localStorage.setItem(keyOf(id), result.time);
  }
  if (isFirst) localStorage.setItem(KNOWN, "yes");
  const keys = new Set(sessions.map(({ id }) => keyOf(id)));
  const stored = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? "");
  for (const key of stored) if (key.startsWith(keyOf("")) && !keys.has(key)) localStorage.removeItem(key);
}

/** True if the session is done, and the user has not looked at it since then in this browser. */
export function isUnread(session: SessionView): boolean {
  return isQuiet(session) && isNew(session);
}

/** Compares the order and not only the value, because another tab can know a newer result. */
function isNew({ id, result }: SessionView): boolean {
  return result !== undefined && result.time > (localStorage.getItem(keyOf(id)) ?? "");
}
