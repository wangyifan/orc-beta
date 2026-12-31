import type { ChatQuote, ChatRow } from "../web/api.ts";
import { wholeQuote } from "../web/quotes.ts";
import { dayText, timeText } from "./board-texts.ts";

/** Only letters and digits, because the page shows a message without the signs of its Markdown. */
const essence = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, "");

/** So many letters are enough to find a part in its message. */
const COMPARED = 60;

/** Says who wrote a message that the user can quote. Undefined for all other rows. */
export function authorOf(row: ChatRow): ChatQuote["from"] | undefined {
  // Without a time, nobody can find the message again. A prompt can have only files.
  if (row.time === undefined || (row.kind !== "prompt" && row.kind !== "answer") || row.text.trim() === "") return undefined;
  return row.kind === "answer" ? "agent" : row.from;
}

/** Quotes the whole message of a row. */
export function quoteOf(row: ChatRow): ChatQuote | undefined {
  const from = authorOf(row);
  return from && row.time !== undefined && "text" in row ? wholeQuote(from, row.time, row.text) : undefined;
}

/** Quotes a text that the user selected in the message of a row. */
export function partOf(row: ChatRow, selected: string): ChatQuote | undefined {
  const from = authorOf(row);
  // The spaces before the first line belong to code.
  const text = selected.replace(/^\s*\n|\s+$/g, "");
  return from && row.time !== undefined && text !== "" ? { from, time: row.time, extent: "part", text } : undefined;
}

/** Finds the first letter of a quoted part in the texts of a message. */
export function findPart(texts: string[], quoted: string): { index: number; offset: number } | undefined {
  const start = essence(quoted).slice(0, COMPARED);
  const places = texts.flatMap((text, index) => [...text.matchAll(/[\p{L}\p{N}]/gu)].flatMap(({ 0: letter, index: offset }) => Array.from(letter, () => ({ index, offset }))));
  const at = texts.map(essence).join("").indexOf(start);
  return start === "" || at < 0 ? undefined : places[at];
}

/** Finds the message of a quote. The numbers of the rows begin again after /clear, so the time decides. */
export function findQuoted(rows: Iterable<ChatRow>, { from, time, text }: ChatQuote): ChatRow | undefined {
  const found = [...rows].filter((row) => row.time === time && authorOf(row) === from);
  // One record of the transcript can have several answers.
  const start = essence(text);
  return found.find((row) => "text" in row && essence(row.text).includes(start)) ?? found[0];
}

/** Says when somebody wrote a message: the time, and the day if it is not today. */
export function whenText(time: string, now: Date): string {
  const day = dayText(time, now);
  return day === "Today" ? timeText(time) : `${day}, ${timeText(time)}`;
}
