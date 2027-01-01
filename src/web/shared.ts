/** What the page and the server share: the order of the leads, the draft of the config, and the terminal. */

/** Puts the items into the order of the names. An item without its name there comes at the end, as before. */
export function arrange<T extends { name: string }>(items: T[], names: string[]): T[] {
  const place = ({ name }: T) => (names.includes(name) ? names.indexOf(name) : names.length);
  return [...items].sort((a, b) => place(a) - place(b));
}

/** The domain whose lead drafts the config, and the id of this lead. */
export const CONFIG_DOMAIN = "orc-config";
export const CONFIG_LEAD = `${CONFIG_DOMAIN}/lead`;

/**
 * Characters that show nothing, or that change how the text around them looks. A tab is fine. Unicode calls the last group
 * "default ignorable", and an agent can still read a text that somebody wrote with them.
 */
const HIDDEN = /([^\P{C}\t]|[\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}])/u;

/** Splits a text of one line at its hidden characters. Each of them becomes a part such as "\u{200b}". */
export function splitHidden(text: string): { text: string; isHidden: boolean }[] {
  const parts = text.split(HIDDEN).map((part, i) => (i % 2 === 0 ? { text: part, isHidden: false } : { text: escape(part), isHidden: true }));
  return parts.filter(({ text }) => text !== "");
}

/** A hidden character could show the user another text than the one that they approve. */
export function visible(text: string): string {
  return splitHidden(text).map(({ text }) => text).join("");
}

function escape(character: string): string {
  return `\\u{${character.codePointAt(0)?.toString(16)}}`;
}

/**
 * What xterm.js sends without a key: answers to queries of tmux (CSI c, n, R, t and $y, OSC, DCS), focus events
 * (CSI I and O) and mouse reports (CSI <). An unknown sequence counts as typed, so that the lead waits in case of doubt.
 * Shift+F3 sends the same text as the answer for a cursor in the first row, so it does not count as typed.
 */
const AUTOMATIC = /^(\x1b\[([?>]?[\d;]*([cnRt]|\$y)|[IO]|<[\d;]+[Mm])|\x1b[\]P][^\x07\x1b]*(\x07|\x1b\\))+$/;

/** True if the input of a web terminal is a key or a paste of the user. */
export function isTyped(input: string): boolean {
  return input !== "" && !AUTOMATIC.test(input);
}

/** The page shows at most so many rows of the history of tmux, which itself keeps 2,000 by default. */
export const MAX_HISTORY_ROWS = 5_000;
