import type { Overview, SessionView, Sound } from "../web/api.ts";
import { Heard, type SessionEvent } from "../web/heard.ts";
import { sessionsOf, waitsForUser } from "./status.ts";

/** The event that brought a session into its present state, if the user has to hear of it. */
function eventOf(session: SessionView): (SessionEvent & { sound: Sound }) | undefined {
  const { role, status, changed, dialog } = session;
  if (waitsForUser(session)) return { sound: "question", changed, topic: dialog?.topic };
  // The lead of a worker reads its answers.
  return role === "lead" && status === "done" ? { sound: "done", changed } : undefined;
}

/** Decides if the page rings, and with which sound. */
export class Rings {
  /** Undefined until the first overview, which has only old events. */
  private heard: Heard | undefined;

  /**
   * Compares the events and not the states, so it also finds a turn that began and ended between two overviews.
   * Several events give one sound.
   */
  next({ domains }: Overview, now = Date.now()): Sound | undefined {
    const isFirst = this.heard === undefined;
    const heard = (this.heard ??= new Heard());
    let sound: Sound | undefined;
    for (const session of sessionsOf(domains)) {
      const event = eventOf(session);
      if (!event) heard.rest(session.id, now);
      else if (heard.isNew(session.id, event, now) && !isFirst && sound !== "question") sound = event.sound;
    }
    return sound;
  }

  /** The next overview counts as the first one. For a page that got no overviews on purpose. */
  forget(): void {
    this.heard = undefined;
  }
}

/**
 * Says what happens to a sound that comes while another one plays, because a file of the user can be long.
 * A question stops a "done", so that it is never late or lost. A "done" waits. The same sound does not start again.
 */
export function follow(playing: Sound | undefined, next: Sound): "play" | "wait" | "skip" {
  if (playing === next) return "skip";
  return playing === "question" ? "wait" : "play";
}
