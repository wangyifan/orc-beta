import type { BuildState } from "../web/api.ts";

/** What the page says if it does not fit to its server. It has no DOM, so that a test can run it. */
export interface BuildLine {
  text: string;
  /** Stands at the end of the text. */
  command?: string;
  canReload?: boolean;
}

/**
 * `state` is the answer of the server, and undefined if it gives none, because it is from before this line. `hadAnswer` is
 * true if a server that gives one has sent the page, or has answered it before. Then somebody has gone back to an older orc.
 */
export function buildLine(hadAnswer: boolean, state: BuildState | undefined): BuildLine | undefined {
  const present = state ?? (hadAnswer ? "old page" : "old server");
  if (present === "same") return undefined;
  if (present === "old page") {
    return { text: "orc has an update. Until you reload this page, some parts may not work. The reload deletes text that you have not sent.", canReload: true };
  }
  return { text: "orc web still runs the old version, so some parts may not work. In the directory of orc, run ", command: "make restart-web" };
}
