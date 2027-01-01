import type { Terminal } from "@xterm/xterm";
import type { RowsView } from "../web/api.ts";

/** Nothing shows between the two, so the user does not see a terminal that is half written. */
const BEGIN = "\x1b[?2026h\x1b[m";
const END = "\x1b[?2026l";
/** Hides the cursor, and makes SO select the letters that are lines. */
const SETUP = "\x1b[?25l\x1b)0";
/** An empty screen and no scrollback. */
const CLEAR = "\x1b[H\x1b[2J\x1b[3J";
const NEXT = "\x1b[m\r\n";
/** So many rows find the place of the user again. */
const PLACE_ROWS = 20;

/**
 * Keeps a terminal the same as the rows of tmux, and keeps the place where the user reads. The live terminal cannot do this:
 * tmux sends only what changes on the screen, so the rows that leave it are not complete. It has no DOM, so that a test can
 * run it.
 */
export class Rows {
  private readonly terminal: Terminal;
  private rows: string[] = [];
  /** What the server needs to send only the rest. */
  known = { size: 0, mark: "" };
  /** The size of the terminal when it got its rows. */
  private written = "";

  constructor(terminal: Terminal) {
    this.terminal = terminal;
    terminal.write(SETUP);
  }

  /** Takes an answer of the server. Returns false if a selection of the user would be lost. Then it changes nothing. */
  async take({ from, rows, size, mark }: RowsView): Promise<boolean> {
    const { terminal } = this;
    const now = [...this.rows.slice(0, from), ...rows];
    // tmux has a line for its status below the screen of the program, or a smaller window of another client.
    while (now.length < size + terminal.rows) now.push("");
    const written = `${terminal.cols}x${terminal.rows}`;
    const screen = this.startOfScreen();
    const same = this.rows.findIndex((row, i) => row !== now[i]);
    if (written === this.written && now.length >= this.rows.length && (same < 0 || (screen !== undefined && same >= screen))) {
      // The scrollback stays as it is, so nothing moves for the user.
      if (same >= 0 || now.length > this.rows.length) await this.write(`\x1b[H\x1b[J${now.slice(screen).join(NEXT)}`);
    } else {
      if (terminal.hasSelection()) return false;
      const { viewportY, baseY } = terminal.buffer.active;
      const isDown = viewportY === baseY;
      const [row = 0, part = 0] = isDown ? [] : this.rowAt(viewportY);
      const place = findPlace(this.rows, now, row);
      await this.write(CLEAR + now.join(NEXT));
      if (!isDown) this.scrollTo(this.lineOf(place) + part);
    }
    this.rows = now;
    this.known = { size, mark };
    this.written = written;
    return true;
  }

  /** Changes the size. The row at the top stays there, and not the one at the bottom, as xterm.js does it. */
  resize(cols: number, rows: number): void {
    const { terminal } = this;
    const { viewportY, baseY } = terminal.buffer.active;
    const [row] = this.rowAt(viewportY);
    terminal.resize(cols, rows);
    if (viewportY < baseY) this.scrollTo(this.lineOf(row));
  }

  private scrollTo(line: number): void {
    const { terminal } = this;
    terminal.scrollToLine(line);
    // xterm.js moves by the difference, and its scrollbar learns of a new size only with the next frame. Then the first
    // call ends at a wrong line, but the scrollbar knows that one.
    if (terminal.buffer.active.viewportY !== line) terminal.scrollToLine(line);
  }

  private write(data: string): Promise<void> {
    return new Promise((resolve) => this.terminal.write(BEGIN + data + END, resolve));
  }

  /** The row at the top of the part that the terminal can still change. Undefined if that is in the middle of a row. */
  private startOfScreen(): number | undefined {
    const [row, part] = this.rowAt(this.terminal.buffer.active.baseY);
    return part === 0 ? row : undefined;
  }

  /** Returns the row of a line, and which part of it. A row has several lines if the window of tmux is wider than the page. */
  private rowAt(line: number): [row: number, part: number] {
    const { active } = this.terminal.buffer;
    let row = -1;
    let part = 0;
    for (let y = 0; y <= line; y++) {
      if (active.getLine(y)?.isWrapped) part++;
      else [row, part] = [row + 1, 0];
    }
    return [Math.max(row, 0), part];
  }

  private lineOf(row: number): number {
    const { active } = this.terminal.buffer;
    let y = 0;
    for (let found = 0; y < active.length; y++) {
      if (!active.getLine(y)?.isWrapped && found++ === row) break;
    }
    return y;
  }
}

/**
 * Finds the row `top` again after tmux has removed old rows, or has broken the rows at another width. It is the place where
 * most of the rows below it are the same, and the nearest one if there are several. If too few are the same, the rows are
 * gone, and a line or an empty input box at another place looks like them. Then the place is as far down as before.
 */
export function findPlace(before: string[], now: string[], top: number): number {
  const seen = before.slice(top, top + PLACE_ROWS).map(plain);
  const texts = now.map(plain);
  let best = Math.floor((top * now.length) / Math.max(before.length, 1));
  let most = 0;
  const enough = seen.filter((text) => text !== "").length / 3;
  // The first rows can be gone, and the next ones are still there.
  for (let start = 1 - seen.length; start < texts.length; start++) {
    // Empty rows are everywhere.
    const count = seen.filter((text, i) => text !== "" && text === texts[start + i]).length;
    if (count > enough && (count > most || (count === most && Math.abs(start - top) < Math.abs(best - top)))) [best, most] = [start, count];
  }
  return Math.max(best, 0);
}

function plain(row: string): string {
  return row.replace(/\x1b\[[\d;:]*m|\x1b\]8;[^\x1b]*\x1b\\|[\x0e\x0f]/g, "").trimEnd();
}
