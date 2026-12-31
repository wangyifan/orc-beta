/**
 * The question of Claude Code 2.1.358 after a change of the account. The texts are from a report of 2026-12-28 and from
 * the strings of the program. The spaces, the empty lines and the breaks are those of the trust dialog, which looks the same.
 */
export const ACCOUNT_OPTIONS = [
  "Exit Claude Code",
  "Change login",
  "Copy to new@example.com (New Name) and continue",
  "Continue, and don't ask again for old@example.com → new@example.com (New Name)",
];

/** Breaks a text as Claude Code does: one cell stays free, and the next lines start below the text. */
function broken(first: string, text: string, width: number): string[] {
  const lines = [first];
  for (const word of text.split(" ")) {
    const line = lines.at(-1) ?? "";
    const isStart = line.trimEnd().length <= first.trimEnd().length && line === (lines.length === 1 ? first : " ".repeat(first.length));
    if (isStart) lines[lines.length - 1] = line + word;
    else if (line.length + 1 + word.length <= width - 1) lines[lines.length - 1] = `${line} ${word}`;
    else lines.push(" ".repeat(first.length) + word);
  }
  return lines;
}

/** Draws the question. `isCompact` leaves out the empty lines. */
export function accountScreen(cursor = 0, width = 100, isCompact = false): string {
  const gap = isCompact ? [] : [""];
  const rows = [
    "● All done.",
    "",
    "─".repeat(width),
    ...broken(" ", "This session belongs to another account", width),
    ...gap,
    ...broken(" ", "Started as    old@example.com", width),
    ...broken(" ", "Logged in as  new@example.com (New Name)", width),
    ...gap,
    ...ACCOUNT_OPTIONS.flatMap((option, i) => broken(i === cursor ? " ❯ " : "   ", option, width)),
    ...gap,
    ...broken(" ", "enter to confirm · esc to exit", width),
  ];
  return `${rows.join("\n")}\n`;
}

export const cursorAfter = (cursor: number, key: string) =>
  (cursor + (key === "Down" ? 1 : key === "Up" ? -1 : 0) + ACCOUNT_OPTIONS.length) % ACCOUNT_OPTIONS.length;
