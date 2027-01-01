import { createHash } from "node:crypto";
import type { Context } from "../commands.ts";
import { findSession, requireRunning } from "../sessions.ts";
import type { RowsView } from "./api.ts";
import { MAX_HISTORY_ROWS } from "./shared.ts";

/** A style, or the change to the letters that are lines (SO) and back (SI). */
const STYLE = /\x1b\[[\d;:]*m|[\x0e\x0f]/g;
/** A style that first takes back all others. */
const RESET = /^\x1b\[0?[;m]/;
/** In a history that is too long for the page, the first row moves in steps of this size. */
const STEP = 1_000;

/** Reads the rows of a session. If the page has the start of the history already, the answer has only the rest. */
export async function readRows(context: Context, id: string, known: { size: number; mark: string }): Promise<RowsView> {
  const session = await findSession(context, [id]);
  requireRunning(session);
  const { size: length, rows } = await context.tmux.captureRows(session.domain, session.name, MAX_HISTORY_ROWS);
  // Otherwise each new row would change the first one, and the page would get all rows again.
  const extra = length > MAX_HISTORY_ROWS ? (STEP - (length % STEP)) % STEP : 0;
  const size = Math.min(length, MAX_HISTORY_ROWS) - extra;
  // tmux gives all styles of the first row only without "extra". So the oldest row on the page can miss its color.
  const complete = carryStyles(rows.slice(extra));
  const markOf = (end: number) => createHash("sha256").update(complete.slice(0, end).join("\n")).digest("base64url");
  const from = known.size > 0 && known.size <= size && markOf(known.size) === known.mark ? known.size : 0;
  return { from, rows: complete.slice(from), size, mark: markOf(size) };
}

/** tmux names a style only where it changes, also over the end of a row. This starts each row with the style that it has. */
export function carryStyles(rows: string[]): string[] {
  let styles: string[] = [];
  let shift = "";
  return rows.map((row) => {
    const start = styles.join("") + shift;
    for (const [style] of row.matchAll(STYLE)) {
      if (style === "\x0e") shift = style;
      else if (style === "\x0f") shift = "";
      else if (RESET.test(style)) styles = [style];
      // The last one wins, so an earlier one with the same text has no effect.
      else styles = [...styles.filter((earlier) => earlier !== style), style];
    }
    return start + row;
  });
}
