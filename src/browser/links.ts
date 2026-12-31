/** A row of the terminal. */
export interface Row {
  /** One character for each cell, so that an index is a column. */
  text: string;
  /** True if the terminal itself broke the line before this row. */
  isWrapped: boolean;
}

/** The part of a URL in one row. The end is exclusive. */
export interface Link {
  url: string;
  row: number;
  start: number;
  end: number;
}

/** Stands for a character that is longer than one, and for the second cell of a Chinese character. */
export const OTHER = "\ufffd";

const URLS = /(?<![a-z0-9])https?:\/\/[!#-;=?-[\]_a-z~]+/gi;
/** The start of a list item or of another URL is never the rest of the URL above it. */
const NEW_TEXT = /^([-*+]|\d+[.)]|\W?https?:\/\/.*)$/i;

/** Finds the web addresses. A URL over several rows gives one link for each row, and each has the full URL. */
export function findLinks(rows: Row[], columns: number): Link[] {
  return joinRows(rows, columns).flatMap(({ text, cells }) =>
    [...text.matchAll(URLS)].flatMap(({ 0: match, index }) => {
      const url = withoutPunctuation(match);
      if (!URL.canParse(url)) return [];
      const links: Link[] = [];
      for (const [row, column] of cells.slice(index, index + url.length)) {
        const last = links.at(-1);
        if (last?.row === row) last.end = column + 1;
        else links.push({ url, row, start: column, end: column + 1 });
      }
      return links;
    }),
  );
}

/** Splits a plain text at its web addresses. */
export function splitLinks(text: string): { text: string; url?: string }[] {
  const parts: { text: string; url?: string }[] = [];
  let end = 0;
  for (const { 0: match, index } of text.matchAll(URLS)) {
    const url = withoutPunctuation(match);
    if (!URL.canParse(url)) continue;
    if (index > end) parts.push({ text: text.slice(end, index) });
    parts.push({ text: url, url });
    end = index + url.length;
  }
  return end < text.length ? [...parts, { text: text.slice(end) }] : parts;
}

/** A text without the breaks inside of its words, and the row and the column of each character. */
interface Line {
  text: string;
  cells: [row: number, column: number][];
}

function joinRows(rows: Row[], columns: number): Line[] {
  const lines: Line[] = [];
  let line: Line | undefined;
  /** The indent of the word at the end of the line, if the word has more than one row. */
  let indent: number | undefined;
  /** Claude Code marks the prompt of the user, which has one free column at the right. */
  let isPrompt = false;
  for (const [i, { text, isWrapped }] of rows.entries()) {
    const start = text.length - text.trimStart().length;
    if (line && isWrapped) indent = undefined;
    else if (line && continues(line, rows[i - 1]!.text.trimEnd().length, text, isPrompt ? columns - 1 : columns, indent)) {
      indent = start;
      line.text = line.text.trimEnd();
      line.cells.length = line.text.length;
    } else {
      lines.push((line = { text: "", cells: [] }));
      indent = undefined;
    }
    const from = indent === undefined ? 0 : start;
    line.text += text.slice(from);
    for (let column = from; column < text.length; column++) line.cells.push([i, column]);
    if (/\s/.test(text.trim())) indent = undefined;
    if (start === 0 && text) isPrompt = text.startsWith("❯");
  }
  return lines;
}

/**
 * True if the row goes on with the last word of the line. Claude Code breaks the text itself, so the terminal does
 * not know it. It breaks a word only if the word is longer than a full row. A shorter one moves to the next row.
 */
function continues(line: Line, end: number, row: string, columns: number, indent: number | undefined): boolean {
  if (end < columns) return false;
  const word = /\S*$/.exec(line.text.trimEnd())![0];
  const rest = /\S+/.exec(row);
  if (!rest || NEW_TEXT.test(rest[0])) return false;
  const [, column] = line.cells[line.text.trimEnd().length - word.length]!;
  if (indent === undefined ? rest.index > column : rest.index !== indent) return false;
  return word.length + rest[0].length > end - rest.index;
}

/** The regular expression also takes the punctuation of the sentence. A bracket stays if the URL opens it. */
function withoutPunctuation(url: string): string {
  const isPaired = (open: string, close: string) => url.split(open).length >= url.split(close).length;
  const isExtra = (last: string) => /[.,:;!?'*]/.test(last) || (last === ")" && !isPaired("(", ")")) || (last === "]" && !isPaired("[", "]"));
  while (isExtra(url.at(-1)!)) url = url.slice(0, -1);
  return url;
}
