import assert from "node:assert/strict";
import { test } from "node:test";
import { findLinks, OTHER, type Row, splitLinks } from "../src/browser/links.ts";

const SHORT = "https://claude.ai/artifact/XNq9ey2yW3DLwLAjMQCUvH";
const LONG = `https://claude.ai/oauth/authorize?code=true&client_id=${"abcdefghij0123456789".repeat(17)}&state=1`;

/** Writes the rows as the page reads them: as wide as the terminal, and a Chinese character has two cells. */
const screen = (columns: number, ...rows: string[]): Row[] =>
  rows.map((row) => ({ text: row.replace(/[⺀-鿿＀-￯。、]/g, `$&${OTHER}`).padEnd(columns), isWrapped: false }));
const find = (columns: number, ...rows: string[]) => findLinks(screen(columns, ...rows), columns).map(({ url, row, start, end }) => [url, row, start, end]);
const urls = (text: string) => find(200, text).map(([url]) => url);

/** Breaks a word as Claude Code does: into full rows with an indent. */
function wrap(columns: number, first: string, word: string, indent: string): string[] {
  const rows = [first + word.slice(0, columns - first.length)];
  const width = columns - indent.length;
  for (let i = columns - first.length; i < word.length; i += width) rows.push(indent + word.slice(i, i + width));
  return rows;
}

test("finds the URLs in a row", () => {
  assert.deepEqual(find(80, `  see ${SHORT} here`), [[SHORT, 0, 6, 55]]);
  assert.deepEqual(find(80, "http://a.b/c and https://localhost:80/?x=1#y"), [["http://a.b/c", 0, 0, 12], ["https://localhost:80/?x=1#y", 0, 17, 44]]);
  assert.deepEqual(find(80, "no address, http:// and https"), []);
});

test("a Chinese character before a URL takes two columns", () => {
  assert.deepEqual(find(80, "看这个链接 https://a.b/c，然后"), [["https://a.b/c", 0, 11, 24]]);
  assert.deepEqual(find(80, "链接https://a.b/c。"), [["https://a.b/c", 0, 4, 17]]);
});

test("the punctuation after a URL does not belong to it", () => {
  for (const end of [".", ",", ")", ":", "!?", "...", "'", "**", '"', ">", "`", "]", "。", "，", "）", "、", "中文"]) {
    assert.deepEqual(urls(`(https://a.b/c${end} x`), ["https://a.b/c"], end);
  }
  assert.deepEqual(urls("https://en.wikipedia.org/wiki/Hack_(typeface)."), ["https://en.wikipedia.org/wiki/Hack_(typeface)"]);
  assert.deepEqual(urls("(https://en.wikipedia.org/wiki/Hack_(typeface))"), ["https://en.wikipedia.org/wiki/Hack_(typeface)"]);
  assert.deepEqual(urls("https://a.b/c/ https://a.b/c-"), ["https://a.b/c/", "https://a.b/c-"]);
});

test("no other protocol becomes a link", () => {
  for (const text of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "ftp://a.b", "xhttps://a.b", "https://%"]) assert.deepEqual(urls(text), [], text);
});

test("each row of a URL has the full URL", () => {
  // Copied from Claude Code 2.1.358 with 53 columns.
  const rows = ["● Short one: https://claude.ai/artifact/XNq9ey2yW3DLw", "  LAjMQCUvH。中文在后面"];
  assert.deepEqual(find(53, ...rows), [[SHORT, 0, 13, 53], [SHORT, 1, 2, 11]]);
  // The prompt of the user has one free column.
  const prompt = ["● before", "", ...wrap(52, "❯ go ", LONG, "  ")];
  assert.deepEqual(find(53, ...prompt).map(([url, row]) => [url, row]), prompt.slice(2).map((_, i) => [LONG, i + 2]));
});

test("a long URL can have many rows, with the indent of a list or without one", () => {
  for (const [first, indent] of [["", ""], ["  Long one: ", "  "], ["  - ", "    "], ["   ⎿  ", "      "]] as const) {
    const rows = wrap(100, first, LONG, indent);
    assert.equal(rows.length, 5);
    assert.deepEqual(find(100, ...rows, "", "next").map(([url, row]) => [url, row]), rows.map((_, i) => [LONG, i]));
  }
  const rows = wrap(50, "  see ", LONG, "  ");
  rows[rows.length - 1] += " and more";
  assert.deepEqual(find(50, ...rows).at(-1), [LONG, rows.length - 1, 2, 2 + ((LONG.length - 44) % 48)]);
});

test("a row that is full by chance does not take the text of the next row", () => {
  // Also copied from Claude Code. It breaks only a word that is longer than a row.
  assert.deepEqual(find(53, "  - see https://en.wikipedia.org/wiki/Hack_(typeface)", "    here"), [["https://en.wikipedia.org/wiki/Hack_(typeface)", 0, 8, 53]]);
  assert.deepEqual(find(50, "❯ hello", "", "● text", "    https://en.wikipedia.org/wiki/Hack_(typeface)", "    here"), [["https://en.wikipedia.org/wiki/Hack_(typeface)", 3, 4, 49]]);
  const full = `  ${"see it at ".repeat(3)}`.padEnd(100 - SHORT.length) + SHORT;
  assert.deepEqual(find(100, full, "  next words"), [[SHORT, 0, 100 - SHORT.length, 100]]);
  const long = `  ${LONG.slice(0, 98)}`;
  for (const next of ["", "  - item", "  2. item", "  https://a.b/c", "        deeper"]) assert.equal(find(100, long, next)[0]?.[0], LONG.slice(0, 98), next);
  // The row is not full.
  assert.deepEqual(find(53, `  ${SHORT}`, "  next words follow it."), [[SHORT, 0, 2, 51]]);
});

test("a row that the terminal wrapped always goes on", () => {
  const rows = screen(20, "see https://a.b/cdef", "gh and more");
  assert.deepEqual(findLinks(rows, 20).map(({ url }) => url), ["https://a.b/cdef"]);
  rows[1]!.isWrapped = true;
  assert.deepEqual(findLinks(rows, 20), [
    { url: "https://a.b/cdefgh", row: 0, start: 4, end: 20 },
    { url: "https://a.b/cdefgh", row: 1, start: 0, end: 2 },
  ]);
});

test("a plain text splits at its URLs, and nothing of it gets lost", () => {
  const text = `see ${SHORT}, and (http://a.b/c). <b> [x](javascript:alert(1)) https://`;
  const parts = splitLinks(text);
  assert.equal(parts.map(({ text }) => text).join(""), text);
  assert.deepEqual(parts.flatMap(({ url }) => url ?? []), [SHORT, "http://a.b/c"]);
  assert.deepEqual(splitLinks("no address"), [{ text: "no address" }]);
  assert.deepEqual(splitLinks(SHORT), [{ text: SHORT, url: SHORT }]);
  assert.deepEqual(splitLinks(""), []);
});
