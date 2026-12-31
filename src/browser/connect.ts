import type { SessionView } from "../web/api.ts";

type Status = SessionView["status"];

/** A worker in the queue and a session that has exited have no tmux session, so the server refuses the terminal. */
export function hasTerminal(status: Status): boolean {
  return status !== "queued" && status !== "exited";
}

/**
 * True if the page connects without a click: the session has a terminal now, and it had none when the page tried or
 * looked last. `last` is the status at that time, or undefined if the page did not know it. If the server refuses for
 * another reason, the status at the last try had a terminal too. So the page does not try in a loop.
 */
export function shouldConnect(last: Status | undefined, now: Status | undefined): boolean {
  return now !== undefined && hasTerminal(now) && (last === undefined || !hasTerminal(last));
}
