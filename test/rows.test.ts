import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { findPlace, Rows } from "../src/browser/rows.ts";
import { carryStyles } from "../src/web/rows.ts";

// The real xterm.js. Without "open", it needs no DOM. Node cannot import its names from the package.
const { Terminal } = createRequire(import.meta.url)("@xterm/xterm") as typeof import("@xterm/xterm");
type Terminal = InstanceType<typeof Terminal>;

const numbers = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `row ${from + i}`);

/** A page with a terminal of 4 rows, and a tmux with a screen of 3 rows and its status line. */
class Page {
  readonly terminal: Terminal = new Terminal({ cols: 20, rows: 4, scrollback: 100 });
  readonly rows = new Rows(this.terminal);

  take(all: string[], from = 0, screen = 3): Promise<boolean> {
    return this.rows.take({ from, rows: all.slice(from), size: all.length - screen, mark: "m" });
  }

  get lines(): string[] {
    const { active } = this.terminal.buffer;
    return Array.from({ length: active.length }, (_, y) => active.getLine(y)!.translateToString(true));
  }

  get top(): string {
    return this.lines[this.terminal.buffer.active.viewportY]!;
  }
}

test("the terminal has the rows of tmux and a free line for its status, also without a history", async () => {
  const page = new Page();
  await page.take(numbers(0, 3));
  assert.deepEqual(page.lines, [...numbers(0, 3), ""]);
  await page.take(numbers(0, 30));
  assert.deepEqual(page.lines, [...numbers(0, 30), ""]);
  assert.deepEqual(page.rows.known, { size: 27, mark: "m" });
});

test("new rows come below without a move of the text that the user reads, and an answer can have only the rest", async () => {
  const page = new Page();
  await page.take([...numbers(0, 10), "box"]);
  page.terminal.scrollToLine(4);
  await page.take([...numbers(0, 50), "box"], 8);
  assert.deepEqual(page.lines, [...numbers(0, 50), "box", ""]);
  assert.equal(page.top, "row 4");
  // The same rows again change nothing.
  await page.take([...numbers(0, 50), "box"], 48);
  assert.deepEqual(page.lines, [...numbers(0, 50), "box", ""]);
});

test("the place stays when tmux removes old rows, clears its history or changes the height", async () => {
  const page = new Page();
  await page.take(numbers(0, 60));
  page.terminal.scrollToLine(40);
  await page.take(numbers(20, 70));
  assert.deepEqual([page.lines, page.top], [[...numbers(20, 70), ""], "row 40"]);
  page.rows.resize(20, 8);
  assert.equal(page.top, "row 40");
  await page.take(numbers(20, 70), 0, 7);
  assert.deepEqual([page.lines, page.top], [[...numbers(20, 70), ""], "row 40"]);
  page.rows.resize(20, 4);
  await page.take(numbers(20, 70));
  assert.deepEqual([page.lines, page.top], [[...numbers(20, 70), ""], "row 40"]);
  await page.take(["new", "", ""]);
  assert.deepEqual(page.lines, ["new", "", "", ""]);
});

test("a window of tmux that is wider than the page has each row one time", async () => {
  const page = new Page();
  const wide = numbers(0, 20).map((row) => `${row} ${"x".repeat(25)}`);
  const joined = () => page.lines.join("").split(/(?=row )/);
  await page.take(wide);
  page.terminal.scrollToLine(10);
  const { top } = page;
  await page.take([...wide, "row 20"], 10);
  assert.deepEqual([joined(), page.top], [[...wide, "row 20"], top]);
  await page.take([...wide, "row 20", "row 21"], 10);
  assert.deepEqual([joined(), page.top], [[...wide, "row 20", "row 21"], top]);
});

test("a selection ends only if the user ends it", async () => {
  const page = new Page();
  await page.take(numbers(0, 30));
  page.terminal.hasSelection = () => true;
  assert.equal(await page.take(numbers(0, 40), 27), true);
  assert.equal(await page.take(numbers(5, 45)), false);
  assert.deepEqual(page.lines, [...numbers(0, 40), ""]);
  page.terminal.hasSelection = () => false;
  assert.equal(await page.take(numbers(5, 45)), true);
  assert.deepEqual(page.lines, [...numbers(5, 45), ""]);
});

test("a row that is gone has no place at a line that only looks like it", () => {
  const box = ["────", "❯", "────"];
  const before = [...box, ...numbers(0, 100)];
  assert.equal(findPlace(before, [...numbers(50, 150), ...box], 0), 0);
  // The first three rows at the place are gone, and the next ones are at the top.
  assert.equal(findPlace(before, numbers(50, 150), 50), 0);
  assert.equal(findPlace(before, numbers(50, 150), 60), 7);
  // The nearest of equal places.
  const same = Array<string>(50).fill("same");
  assert.equal(findPlace(same, same, 20), 20);
  assert.equal(findPlace([], ["a"], 0), 0);
});

test("each row has its own style, so the terminal can write from any row on", async () => {
  // As "capture-pane -e": the style goes on over the end of the row.
  const captured = ["\x1b[1m\x1b[31mred", "still red", "\x1b[32mgreen\x1b[0m", "plain", "\x0eqqq", "qq\x0f", "text"];
  const rows = carryStyles(captured);
  assert.deepEqual(rows, ["\x1b[1m\x1b[31mred", "\x1b[1m\x1b[31mstill red", "\x1b[1m\x1b[31m\x1b[32mgreen\x1b[0m", "\x1b[0mplain", "\x1b[0m\x0eqqq", "\x1b[0m\x0eqq\x0f", "\x1b[0mtext"]);
  const page = new Page();
  await page.take(rows);
  await page.take([...rows, "end"], 4);
  assert.deepEqual(page.lines, ["red", "still red", "green", "plain", "───", "──", "text", "end", ""]);
  const color = (y: number) => page.terminal.buffer.active.getLine(y)!.getCell(0)!.getFgColor();
  assert.deepEqual([0, 1, 2, 3].map(color), [1, 1, 2, -1]);
  // An endless output with colors and without a reset does not make the rows longer and longer.
  const long = carryStyles(Array.from({ length: 1000 }, (_, i) => `\x1b[3${i % 7}mtext`));
  assert.ok(Math.max(...long.map(({ length }) => length)) < 60);
});
