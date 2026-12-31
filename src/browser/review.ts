import type { DiffLine } from "../web/api.ts";

/** This much of a line is enough to find it. */
const MAX_CODE = 200;

/** A note of the user on one line of a diff. */
export interface Note {
  path: string;
  line: DiffLine;
  text: string;
}

/** Writes all notes as one prompt. The line itself is there too, because the first edit moves the numbers. */
export function composeReview(notes: Note[]): string {
  const sorted = notes.toSorted((a, b) => (a.path === b.path ? a.line.line - b.line.line : a.path < b.path ? -1 : 1));
  const items = sorted.map(({ path, line, text }) => {
    const place = `${path}:${line.line}${line.kind === "removed" ? " (removed line)" : ""}`;
    const code = line.text.trim().slice(0, MAX_CODE);
    return `- ${place} - ${text.trim().replaceAll("\n", "\n  ")}${code && `\n  > ${code}`}`;
  });
  return ["Review of your changes. Address each note:", "", ...items].join("\n");
}

/** A line keeps its note after a reload if its place and its text are the same. */
export function noteKey(path: string, { kind, line, text }: DiffLine): string {
  return JSON.stringify([path, kind === "removed", line, text]);
}
