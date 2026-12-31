/** The block is never lower than this, so that the mouse can hold it in a long chat. */
export const MIN_BLOCK_PX = 24;
/** A line of the strip has one pixel, and one pixel is free below it. */
export const PITCH_PX = 2;
/** A message of the user is never smaller than this, so that it stays a landmark in a long chat. Without the gap, many of them would be one area. */
const OWN_PX = { width: 24, height: 3, gap: 2 };
/** The line of a tool call is at most this part of the width. */
const STEP_WIDTH = 0.4;

/** The chat as it scrolls, in pixels. */
export interface ChatView {
  /** The visible height. It is also the height of the strip. */
  height: number;
  /** The height of the whole conversation. */
  content: number;
  /** The distance from the start of the conversation to the first visible line. */
  scroll: number;
}

interface Span {
  top: number;
  height: number;
}

const clamp = (value: number, most: number) => Math.max(0, Math.min(value, most));

/** False if the chat fits on the screen. Browsers round, so a rest of one pixel does not count. */
export function canScroll({ height, content }: ChatView): boolean {
  return height > 0 && content - height > 1;
}

/** The place of the block in the strip. At the ends of the chat, it is exactly at the ends of the strip. */
export function blockOf({ height, content, scroll }: ChatView): Span {
  const size = Math.min(height, Math.max(MIN_BLOCK_PX, (height * height) / content));
  return { top: clamp(scroll / (content - height), 1) * (height - size), height: size };
}

/** The mouse holds the block. All places of the mouse count from the top of the strip, and can be outside of it. */
export class Hold {
  /** The distance from the top of the block to the mouse. */
  private readonly offset: number;
  /** Where the chat has to scroll. */
  scroll: number;
  /** True if the user has moved the block to the end. */
  isAtEnd = false;

  /** A press next to the block first brings that place of the conversation to the middle of the screen. */
  constructor(y: number, view: ChatView) {
    const block = blockOf(view);
    const isOnBlock = y >= block.top && y < block.top + block.height;
    const most = view.content - view.height;
    this.scroll = isOnBlock ? view.scroll : clamp((y * view.content) / view.height - view.height / 2, most);
    this.isAtEnd = this.scroll >= most - 1;
    this.offset = y - (isOnBlock ? block.top : blockOf({ ...view, scroll: this.scroll }).top);
  }

  /** The conversation can have grown since the last move. The block still stays under the mouse. */
  move(y: number, view: ChatView): void {
    const way = view.height - blockOf(view).height;
    const part = way > 0 ? clamp((y - this.offset) / way, 1) : 0;
    this.scroll = part * (view.content - view.height);
    this.isAtEnd = part === 1;
  }
}

/** What a row of the chat is in the strip. `own` is a message of the user. One of the lead or of orc is drawn as an `answer`. */
export type RowKind = "own" | "answer" | "step";

export interface Row extends Span {
  kind: RowKind;
  width: number;
}

/** A line of text, or a block such as a table, code or a picture. Its place is the one in its row. */
export interface Part extends Span {
  left: number;
  width: number;
  isBlock: boolean;
}

/** A rectangle in the strip. */
export interface Mark extends Span {
  paint: "own" | "text" | "step" | "block";
  left: number;
  width: number;
}

/**
 * Turns the rows into rectangles. `scale` makes strip pixels out of chat pixels, and `width` is the one of the strip.
 *
 * In a long chat, one pixel of the strip has several lines of text. All of them together would be a grey area, so each
 * place of the strip shows only the first line that belongs there, with its real length. `partsOf` reads the page, so it
 * runs only for a row that has such a line. So the work depends on the height of the strip and not on the length of the chat.
 */
export function marksOf<T extends Row>(rows: Iterable<T>, partsOf: (row: T) => Part[], scale: { x: number; y: number }, width: number): Mark[] {
  const marks: Mark[] = [];
  const own: Mark[] = [];
  /** The first line of the strip that is free. */
  let free = 0;
  for (const row of rows) {
    const top = row.top * scale.y;
    const height = row.height * scale.y;
    if (row.kind === "own") {
      const last = own.at(-1);
      const start = last ? Math.max(top, last.top + last.height + OWN_PX.gap) : top;
      // One that has no place of its own is at the mark before it. The tooltip knows both.
      if (start === top || start < top + height) {
        const size = Math.min(width, Math.max(OWN_PX.width, row.width * scale.x));
        own.push({ paint: "own", left: width - size, width: size, top: start, height: Math.max(OWN_PX.height, top + height - start) });
      }
      free = Math.max(free, Math.ceil((top + height) / PITCH_PX));
      continue;
    }
    if (Math.floor((top + height) / PITCH_PX) < free) continue;
    for (const part of partsOf(row)) {
      const start = (row.top + part.top) * scale.y;
      const size = part.height * scale.y;
      const left = clamp(part.left * scale.x, width);
      const long = Math.min(Math.max(1, part.width * scale.x), width - left);
      if (part.isBlock && size >= PITCH_PX) {
        const from = Math.max(start, free * PITCH_PX);
        if (start + size > from) marks.push({ paint: "block", left, width: long, top: from, height: start + size - from });
        free = Math.max(free, Math.ceil((start + size) / PITCH_PX));
        continue;
      }
      const line = Math.floor(start / PITCH_PX);
      if (line < free) continue;
      const isStep = row.kind === "step";
      marks.push({ paint: isStep ? "step" : part.isBlock ? "block" : "text", left, width: isStep ? Math.min(long, width * STEP_WIDTH) : long, top: line * PITCH_PX, height: 1 });
      free = line + 1;
    }
  }
  // The messages of the user come last, because a small one is higher here than in the chat, and nothing may cover it.
  return [...marks, ...own];
}

/** The last message of the user that begins above the mouse. A message that begins in the pixel of the mouse counts too. */
export function ownAbove<T extends Row>(rows: T[], y: number, { height, content }: ChatView): T | undefined {
  const place = ((y + 1) * content) / height;
  return rows.findLast(({ kind, top }) => kind === "own" && top < place);
}

/** The first line of a message that is not empty. A message can have only files. */
export function firstLine({ text, files = [] }: { text: string; files?: { name: string }[] | undefined }): string {
  return text.trim().split("\n")[0]?.trim() || files.map(({ name }) => name).join(", ");
}
