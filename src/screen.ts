/**
 * Reads the input box of the Claude Code TUI from `tmux capture-pane -e`.
 * `orc send` uses this to avoid keys that would answer a dialog. Session status comes from hooks.
 */

// The box is a rule, then a line that starts with this prompt. Dialogs also use "❯", but not below a rule.
const PROMPT = "❯\u00a0";
export const RULE = /^─{10}/;
/** After /rename, the rule above the box ends with the name. A long name in a narrow window leaves no dash before it. */
const NAMED_RULE = /^─* \S.* ─$/;
const DIM = /\x1b\[2m.*?(\x1b\[0m|$)/g;
/** Colors, and the start and end of a link (OSC 8). */
const STYLE = /\x1b\[[0-9;:]*m|\x1b\]8;.*?(\x1b\\|\x07)/g;

/** Returns the first line of text in the input box, "" if it is empty, or undefined if there is no box. */
export function inputBoxText(screen: string): string | undefined {
  const row = rowOfBox(plainLines(screen));
  if (row < 0) return undefined;
  // The placeholder is dim. Typed text is not.
  return (screen.split("\n")[row] ?? "").replace(DIM, "").replace(STYLE, "").slice(PROMPT.length).trim();
}

/**
 * True if Claude Code names Escape below the input box as the key that stops what it does now: a turn or a compaction.
 * It does not name the key while the box has a text.
 */
export function showsInterruptKey(screen: string): boolean {
  const lines = plainLines(screen);
  const row = rowOfBox(lines);
  const bottom = lines.findIndex((line, i) => i > row && RULE.test(line));
  return row >= 0 && bottom >= 0 && lines.slice(bottom).some((line) => /\besc to interrupt\b/.test(line));
}

/** The last match, because earlier prompts stay on the screen above the box. */
function rowOfBox(lines: string[]): number {
  return lines.findLastIndex((line, i) => line.startsWith(PROMPT) && isTopOfBox(lines[i - 1] ?? ""));
}

function isTopOfBox(line: string): boolean {
  return RULE.test(line) || NAMED_RULE.test(line);
}

/** Returns the lines of a screen without styles. */
export function plainLines(screen: string): string[] {
  return screen.replace(STYLE, "").split("\n").map((line) => line.replace(/ +$/, ""));
}
