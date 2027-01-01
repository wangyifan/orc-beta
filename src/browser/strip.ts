/** The block is never lower than this, so that the user can find it in a long chat. */
export const MIN_BLOCK_PX = 6;
/** The mouse can hold the block in an area that is never lower than this. */
export const GRAB_PX = 24;
/** A press next to the block is a click until the mouse has moved this far. */
const DRAG_PX = 3;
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

/** The place of a message of the user in the strip. A small one is higher than in the chat, with its true place in the middle. */
function ownSpan(row: Span, scale: number): Span {
  const height = Math.max(OWN_PX.height, row.height * scale);
  return { top: Math.max(0, (row.top + row.height / 2) * scale - height / 2), height };
}

const clamp = (value: number, most: number) => Math.max(0, Math.min(value, most));

/** False if the chat fits on the screen. Browsers round, so a rest of one pixel does not count. */
export function canScroll({ height, content }: ChatView): boolean {
  return height > 0 && content - height > 1;
}

/**
 * The place of the block in the strip: what is on the screen, in the same scale as the marks. Only in a very long chat, the
 * block is higher than that, and then the true place is in its middle.
 */
export function blockOf({ height, content, scroll }: ChatView): Span {
  const scale = height / content;
  const size = Math.min(height, Math.max(MIN_BLOCK_PX, height * scale));
  const middle = (clamp(scroll, content - height) + height / 2) * scale;
  return { top: clamp(middle - size / 2, height - size), height: size };
}

/** The mouse holds the block. All places of the mouse count from the top of the strip, and can be outside of it. */
export class Hold {
  /** The distance from the true place of the first visible line to the mouse. */
  private readonly offset: number;
  /** Where the chat has to scroll. */
  scroll: number;
  /** True if the user has moved the block to the end. */
  isAtEnd = false;
  /** Where the chat has to scroll if the button goes up now: the press was a click next to the block. */
  click: number | undefined;
  private readonly start: number;

  /**
   * A press brings that place of the conversation to the middle of the screen. But the block can be too low for the mouse.
   * So directly above and below it, the chat waits: a drag from there moves the block, and only a click goes to the place.
   */
  constructor(start: number, view: ChatView) {
    this.start = start;
    const { top, height } = blockOf(view);
    const near = Math.max(0, GRAB_PX - height) / 2;
    const isOnBlock = start >= top && start < top + height;
    const isNear = start >= top - near && start < top + height + near;
    const most = view.content - view.height;
    const place = clamp((start * view.content) / view.height - view.height / 2, most);
    this.scroll = isNear ? view.scroll : place;
    if (isNear && !isOnBlock) this.click = place;
    this.isAtEnd = this.scroll >= most - 1;
    this.offset = start - (this.scroll * view.height) / view.content;
  }

  /** The conversation can have grown since the last move. The block still stays under the mouse. */
  move(y: number, view: ChatView): void {
    if (this.click !== undefined && Math.abs(y - this.start) < DRAG_PX) return;
    this.click = undefined;
    const most = view.content - view.height;
    this.scroll = clamp(((y - this.offset) * view.content) / view.height, most);
    this.isAtEnd = this.scroll === most;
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
      const place = ownSpan(row, scale.y);
      const start = last ? Math.max(place.top, last.top + last.height + OWN_PX.gap) : place.top;
      // One that has no place of its own is at the mark before it. The tooltip knows both.
      if (start === place.top || start < top + height) {
        const size = Math.min(width, Math.max(OWN_PX.width, row.width * scale.x));
        own.push({ paint: "own", left: width - size, width: size, top: start, height: Math.max(OWN_PX.height, place.top + place.height - start) });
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

/** The last message of the user whose mark begins above the mouse. One that begins in the pixel of the mouse counts too. */
export function ownAbove<T extends Row>(rows: T[], y: number, { height, content }: ChatView): T | undefined {
  return rows.findLast((row) => row.kind === "own" && ownSpan(row, height / content).top < y + 1);
}

/** The first line of a message that is not empty. A message can have only files. */
export function firstLine({ text, files = [] }: { text: string; files?: { name: string }[] | undefined }): string {
  return text.trim().split("\n")[0]?.trim() || files.map(({ name }) => name).join(", ");
}
