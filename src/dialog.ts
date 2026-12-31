import { createHash } from "node:crypto";
import { inputBoxText, plainLines } from "./screen.ts";

/** A question of Claude Code on the screen: a permission prompt, a question of Claude, or the folder trust dialog. */
export interface Dialog {
  /** A hash of the text and the options. The same id means that the user saw this dialog. */
  id: string;
  /** A hash of the letters. Unlike the id, it stays the same if the size of the window or a number in the text changes. */
  topic: string;
  /** True if Claude Code asks this now. False for a menu that somebody opened, such as /model, and for text that only looks like a dialog. */
  isQuestion: boolean;
  /** What Escape does, such as "cancel" or "exit". */
  escape: string | undefined;
  text: string;
  /** The part of the text that the user approves: a command, a plan, or the path and the changes of a file. Absent if orc does not know the layout. */
  code?: [start: number, end: number] | undefined;
  /** True if that part is Markdown and not a text from the screen. */
  isMarkdown?: boolean | undefined;
  /** Present if the user approves a plan. `file` is the end of the name of its file, and `question` the text below the plan. */
  plan?: { file: string; question: string } | undefined;
  /** True if the dialog is higher than the screen, so that its start is missing. */
  cut: boolean;
  options: DialogOption[];
  /** The index of the marked option. */
  cursor: number;
  /** True if the cursor is in a text field. A digit is then a letter of the text, and selects nothing. */
  inField: boolean;
  /** The text that is already in the text field. The options and the id are the same as with an empty field. */
  typed?: string | undefined;
}

export interface DialogOption {
  label: string;
  detail?: string | undefined;
  /** The number key that selects the option at once. */
  key?: string | undefined;
  /** True if the option is a text field. */
  typed?: boolean | undefined;
}

const CURSOR = /^ +❯ +(?=\S)/;
const OPTION = /^ +(❯ +)?(?:(\d)\. +)?/;
const FIRST = /^ +(❯ +)?1\. /;
/** Claude Code leaves this many cells free at the right side. */
const MARGIN = 2;
/** Claude Code puts one such line above a command or a change, and one below it. The text between them has an indent. */
const DASHES = /^╌+$/;
/** The titles of a prompt with the path of a file below them. */
const FILE_TITLE = /^(Edit|Create|Overwrite) file\n/;
/** The line above a dialog, or above the menu of a command. */
const TOP = /^[─▔]{10}/;
const MENU_TOP = /^▔/;
/** A command in the conversation. Its menu opens directly below it. */
const COMMAND = /^❯[ \u00a0]\/\w/;
/** Stands between the options and the keys if the dialog is higher than the screen. */
const CLIPPED = /^ *↑ \d+ more lines?$/;
/** The keys below a plan name its file: "ctrl+g to edit in Vim · …73785ba8.md". */
const PLAN_FILE = /\bctrl\+g to edit\b.*?([^\s/…]+\.md)\b/i;
/** Stands below the text field of a plan. */
const FEEDBACK = /^ +(shift\+tab to approve with this feedback)$/;
/** Claude Code shows these in an empty text field, in the place of a label. */
const [PLAN_FIELD, QUESTION_FIELD] = ["Tell Claude what to change", "Type something else"];
/** An empty field with the cursor has a dim text, and a typed text is not dim. So a new version can have another placeholder. */
const PLACEHOLDER = /\d\. (?:\x1b\[[0-9;:]*m)*(?:\[.\] )?(?:\x1b\[[0-9;:]*m)*?\x1b\[2m/;
/** Only the text field of a question has this key. The keys of a plan always have it. */
const EDITOR_KEY = /\bctrl\+g to edit\b/i;
/** The last line of each dialog names its keys. During a turn, "esc to interrupt" can stand there. */
const KEYS = /\besc to (?!interrupt)(\w+)/i;

/** Reads the dialog from `tmux capture-pane`. Returns undefined if it finds none. */
export function parseDialog(screen: string): Dialog | undefined {
  if (inputBoxText(screen) !== undefined) return undefined;
  const lines = plainLines(screen);
  const marked = lines.findLastIndex((line) => CURSOR.test(line));
  if (marked < 0) return undefined;

  const lineAt = (row: number) => lines[row] ?? "";
  const keys = lastParagraph(lines);
  const file = PLAN_FILE.exec(keys)?.[1];
  const field = findField(lines, marked, keys, (row) => PLACEHOLDER.test(screen.split("\n")[row] ?? ""));

  // The options are one block. Only a text field can have empty lines. The question can stand directly above the block.
  const column = textColumn(lineAt(marked));
  let start = marked;
  while (!FIRST.test(lineAt(start)) && lineAt(start - 1) !== "" && textColumn(lineAt(start - 1)) >= column) start--;
  let end = field?.end ?? marked + 1;
  // In a low window, the line with the keys can follow directly. It starts further left.
  while (lineAt(end) !== "" && textColumn(lineAt(end)) >= column) end++;

  const options: DialogOption[] = [];
  let cursor = 0;
  let labelColumn = 0;
  const rule = lines.slice(0, start).findLastIndex((line) => TOP.test(line));
  const width = rule < 0 ? Infinity : lineAt(rule).length;
  for (const [i, line] of lines.slice(start, end).entries()) {
    // The text of a field can look like an option.
    if (field && start + i > field.row && start + i < field.end) continue;
    const [prefix = "", mark, key] = OPTION.exec(line) ?? [];
    const label = line.slice(prefix.length);
    // A line below an option continues it, or is its description. Only an option starts further left.
    const isNumbered = options.some((option) => option.key !== undefined);
    // Claude Code broke the line above if the next word did not fit.
    const above = lineAt(start + i - 1);
    const [last, first] = [above.split(" ").at(-1) ?? "", label.split(" ")[0] ?? ""];
    const isWrapped = above.length + 1 + first.length > width - MARGIN;
    const isContinued = isWrapped && continues(options.at(-1)?.label ?? "", label);
    const startsOption = isNumbered ? prefix.length < labelColumn : prefix.length === labelColumn && !isContinued;
    if (options.length === 0 || mark !== undefined || key !== undefined || startsOption) {
      if (mark !== undefined) cursor = options.length;
      const isField = field?.row === start + i;
      const shown = isField ? field.label : label;
      options.push({ label: shown, key, typed: /^(\[.\] )?Type something/.test(shown) || undefined });
      if (isField && field.detail !== undefined) options.at(-1)!.detail = field.detail;
      labelColumn = prefix.length + (/^\[.\] /.exec(label)?.[0].length ?? 0);
    } else {
      const option = options.at(-1);
      // A long path fits on no line, so Claude Code broke it without a space.
      const isBroken = above.length >= width - MARGIN && last.length + first.length > width - MARGIN - labelColumn;
      const separator = isBroken ? "" : " ";
      if (option?.detail !== undefined) option.detail += separator + label;
      else if (option && isWrapped) option.label += separator + label;
      else if (option) option.detail = label;
    }
  }

  // A plan stands above the question, and one more line is between them. In a low window, only the lines of its frame can be left.
  const hasPlan = DASHES.test(lineAt(rule - 2)) && lineAt(rule - 1) === "";
  const top = hasPlan ? lines.slice(0, rule).findLastIndex((line) => TOP.test(line)) : rule;
  const raw = lines.slice(top + 1, start).map((line, i) => (top + 1 + i === rule ? "" : line));
  const content = raw.map((line) => (DASHES.test(line) ? "" : line));
  const shown = withoutIndent(content);
  const text = joinParagraphs(shown);
  const frame = raw.flatMap((line, i) => (DASHES.test(line) ? [i] : []));
  // If the start does not fit on the screen, the first line of the frame can be missing.
  if (top < 0 && frame.length === 1) frame.unshift(-1);
  // The id is from before orc removed the whole indent. So a page that was open during that update can still answer.
  const plain = joinParagraphs(content.map((line) => line.replace(/^ /, "")));
  const letters = lettersOf([plain, ...options.flatMap(({ label, detail = "" }) => [label, detail])].join(""));
  const escape = KEYS.exec(keys)?.[1];
  const code = findCode(shown, frame, text);
  // Without its frame, the text of a plan is missing too.
  const cut = top < 0 || lines.slice(end).some((line) => CLIPPED.test(line)) || (file !== undefined && !code);
  const isQuestion = escape !== undefined && !isMenu(lines, rule);
  const id = hash(JSON.stringify([plain, options]));
  // After the id, which is from before orc knew this field.
  if (field?.detail !== undefined) options.at(-1)!.typed = true;
  return {
    ...{ id, topic: hash(letters), isQuestion, escape, text, code, cut, options, cursor },
    ...{ inField: field?.row === marked, typed: field?.text },
    plan: file === undefined ? undefined : { file, question: joinParagraphs(withoutIndent(lines.slice(rule + 1, start))) },
  };
}

interface Field {
  /** The first line of the field, and the line after its last one. */
  row: number;
  end: number;
  /** The label and the description of the option, as if the field were empty. */
  label: string;
  detail?: string | undefined;
  /** Absent if the field is empty. */
  text?: string | undefined;
}

/**
 * Finds the text field of a plan, or the one of a question that has the cursor. Its text stands in the place of the
 * label. In a question, a field without the cursor looks like each other option.
 */
function findField(lines: string[], marked: number, keys: string, isPlaceholder: (row: number) => boolean): Field | undefined {
  const lineAt = (row: number) => lines[row] ?? "";
  const textOf = (row: number, end: number, column: number) =>
    lines.slice(row, end).map((line) => line.slice(column)).join("\n").trimEnd();
  if (PLAN_FILE.test(keys)) {
    const last = lines.findLastIndex((line, i) => i > marked && FEEDBACK.test(line));
    if (last < 0) return undefined;
    // The lines of the text start further right than the options.
    const column = textColumn(lineAt(marked));
    const row = lines.slice(0, last).findLastIndex((line) => /^ +(❯ +)?\d\. /.test(line) && textColumn(line) === column);
    const text = textOf(row, last, column);
    return { row, end: last + 1, label: PLAN_FIELD, detail: FEEDBACK.exec(lineAt(last))?.[1], text: text === PLAN_FIELD || isPlaceholder(row) ? undefined : text };
  }
  if (!EDITOR_KEY.test(keys)) return undefined;
  const indent = textColumn(lineAt(marked));
  const box = /^\[.\] /.exec(lineAt(marked).slice(indent))?.[0] ?? "";
  const column = indent + box.length;
  let end = marked + 1;
  for (let row = end; row < lines.length && (lineAt(row) === "" || lineAt(row).search(/[^ ]/) >= column); row++) if (lineAt(row) !== "") end = row + 1;
  const text = textOf(marked, end, column);
  return { row: marked, end, label: box + QUESTION_FIELD, text: text === QUESTION_FIELD || isPlaceholder(marked) ? undefined : text };
}

/**
 * Returns the lines of a text field that is higher than the screen. Then its first line, the options and the cursor are
 * missing, and `parseDialog` finds nothing.
 */
export function fieldBelowTop(screen: string): string | undefined {
  if (inputBoxText(screen) !== undefined) return undefined;
  const lines = plainLines(screen);
  if (!EDITOR_KEY.test(lastParagraph(lines)) || lines.some((line) => CURSOR.test(line))) return undefined;
  const bottom = lines.findLastIndex((line) => line !== "");
  const keysStart = lines.slice(0, bottom).findLastIndex((line) => line === "" || CLIPPED.test(line));
  const above = lines.slice(0, keysStart + 1);
  const isEnd = (line: string) => line === "" || CLIPPED.test(line) || FEEDBACK.test(line) || /^ +(Next|Submit)$/.test(line);
  while (above.length > 0 && isEnd(above.at(-1) ?? "")) above.pop();
  return above.join("\n");
}

/** True if both are the same question. Its start can be missing in one of them, because a text field makes a dialog higher. */
export function isSameQuestion(a: Dialog, b: Dialog): boolean {
  const optionsOf = ({ options }: Dialog) => lettersOf(options.map(({ label, detail = "" }) => label + detail).join(""));
  const [first, second] = [lettersOf(a.text), lettersOf(b.text)];
  return optionsOf(a) === optionsOf(b) && a.plan?.file === b.plan?.file && (first.endsWith(second) || second.endsWith(first));
}

/** The first line of the text that does not come from the command, the change or the plan. */
export function titleOf({ text, code: [start, end] = [0, 0] }: Pick<Dialog, "text" | "code">): string {
  return (text.slice(0, start) + text.slice(end)).trim().split("\n")[0] ?? "";
}

/** Returns the place of the lines inside the frame in the text. In case of doubt it returns undefined, and the user sees one plain text. */
function findCode(lines: string[], frame: number[], text: string): Dialog["code"] {
  const [top, bottom] = frame;
  if (top === undefined || bottom === undefined || frame.length !== 2) return undefined;
  const [head = "", code = "", tail = ""] = [lines.slice(0, Math.max(top, 0)), lines.slice(top + 1, bottom), lines.slice(bottom + 1)].map(joinParagraphs);
  if (code === "" || [head, code, tail].filter((part) => part !== "").join("\n\n") !== text) return undefined;
  const start = head === "" ? 0 : head.length + 2;
  return [FILE_TITLE.exec(text)?.[0].length ?? start, start + code.length];
}

/** Removes the spaces that all lines have before them. A permission prompt has one, and a question of Claude has two. */
function withoutIndent(lines: string[]): string[] {
  const indent = Math.min(...lines.filter((line) => line !== "").map((line) => line.search(/[^ ]/)));
  return lines.map((line) => line.slice(indent));
}

function joinParagraphs(lines: string[]): string {
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
}

export function lettersOf(text: string): string {
  return text.replace(/\P{L}/gu, "");
}

export function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

/**
 * Options without numbers have no mark at their start, so a long one can look like two. An option starts with a
 * capital or a box, and a name in brackets can also have a capital.
 */
function continues(option: string, line: string): boolean {
  return !/^[\p{Lu}[]/u.test(line) || option.split("(").length > option.split(")").length;
}

function lastParagraph(lines: string[]): string {
  const end = lines.findLastIndex((line) => line !== "") + 1;
  const start = lines.slice(0, end).lastIndexOf("") + 1;
  return lines.slice(start, end).map((line) => line.trim()).join(" ");
}

/** Claude Code has two layouts for the menu of a command: a special line above it, or the command itself above a normal line. */
function isMenu(lines: string[], rule: number): boolean {
  if (rule < 0) return false;
  // A command that is complete has its result below it, after "⎿".
  const above = lines.slice(0, rule);
  const paragraph = above.slice(0, above.findLastIndex((line) => line !== "") + 1);
  const command = paragraph.slice(paragraph.lastIndexOf("") + 1);
  return MENU_TOP.test(lines[rule] ?? "") || (COMMAND.test(command[0] ?? "") && !command.some((line) => line.includes("⎿")));
}

function textColumn(line: string): number {
  return OPTION.exec(line)?.[0].length ?? 0;
}
