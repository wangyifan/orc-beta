/** A mouse that moves less than this makes a click. */
export const START_PX = 5;
/** A finger that rests for this time holds the row. Browsers open the menu of a link after about 500 ms. */
export const HOLD_MS = 400;
/** A finger never rests completely. One that moves more than this before the time is over scrolls the list. */
export const HOLD_PX = 10;

/** The list scrolls while the pointer is this near to its edge, and faster if it is nearer. */
const EDGE_PX = 56;
const MIN_SPEED = 120;
const MAX_SPEED = 900;

interface Point {
  x: number;
  y: number;
}

/** Decides when a press on a lead becomes a drag. It has no DOM, so that a test can run it. */
export class Press {
  private readonly begin: () => void;
  private start: (Point & { isMouse: boolean }) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Stays true until the next press, because the browser can send a click after the drag. */
  hasDragged = false;

  /** `begin` runs when the drag starts. */
  constructor(begin: () => void) {
    this.begin = begin;
  }

  /** True while the press can still become a drag. */
  get isWaiting(): boolean {
    return this.start !== undefined;
  }

  down({ x, y }: Point, isMouse: boolean): void {
    this.end();
    this.hasDragged = false;
    this.start = { x, y, isMouse };
    if (!isMouse) this.timer = setTimeout(() => this.drag(), HOLD_MS);
  }

  move({ x, y }: Point): void {
    if (!this.start) return;
    const distance = Math.hypot(x - this.start.x, y - this.start.y);
    if (!this.start.isMouse && distance > HOLD_PX) this.end();
    else if (this.start.isMouse && distance >= START_PX) this.drag();
  }

  /** The pointer is up, or the browser has taken it, for example to scroll. */
  end(): void {
    clearTimeout(this.timer);
    this.start = undefined;
  }

  private drag(): void {
    this.end();
    this.hasDragged = true;
    this.begin();
  }
}

/** A lead with its open workers, as it stood at the start of the drag. */
export interface Block {
  top: number;
  height: number;
}

/** Keeps the held block between the first and the last place. */
export function limitOffset(blocks: Block[], from: number, offset: number): number {
  const [held, first, last] = [blocks[from]!, blocks[0]!, blocks.at(-1)!];
  return Math.max(first.top - held.top, Math.min(offset, last.top + last.height - held.top - held.height));
}

/**
 * Returns the place where the held block lands. It takes the place of another block when its edge has passed the middle of
 * that block. With the middle of the held block, a lead with many workers would need a long way to pass a small one.
 */
export function landingOf(blocks: Block[], from: number, offset: number): number {
  const top = blocks[from]!.top + offset;
  const bottom = top + blocks[from]!.height;
  const middles = blocks.map((block) => block.top + block.height / 2);
  const before = middles.findIndex((middle, i) => i < from && top < middle);
  return before >= 0 ? before : middles.findLastIndex((middle, i) => i === from || (i > from && bottom > middle));
}

/** How far a block moves to make place, while the held block would land at `to`. */
export function shiftOf(blocks: Block[], from: number, to: number, i: number): number {
  const isPassed = from < to ? i > from && i <= to : i >= to && i < from;
  if (!isPassed) return 0;
  const gap = blocks[1]!.top - blocks[0]!.top - blocks[0]!.height;
  return (blocks[from]!.height + gap) * (from < to ? -1 : 1);
}

/** The top of the place where the held block lands. */
export function slotOf(blocks: Block[], from: number, to: number): number {
  const target = blocks[to]!;
  return from < to ? target.top + target.height - blocks[from]!.height : target.top;
}

/**
 * How fast the list scrolls, in pixels per second. Below 0, it scrolls up. `start` is where the drag began: a row that is
 * near to an edge from the start must not scroll the list before it moves there.
 */
export function scrollSpeed(y: number, start: number, { top, bottom }: { top: number; bottom: number }): number {
  const speed = (rest: number) => MIN_SPEED + (MAX_SPEED - MIN_SPEED) * Math.min(1, 1 - rest / EDGE_PX);
  if (y < start && y - top < EDGE_PX) return -speed(y - top);
  if (y > start && bottom - y < EDGE_PX) return speed(bottom - y);
  return 0;
}

/** Returns a copy with one item in another place. */
export function moveItem<T>(items: T[], from: number, to: number): T[] {
  const moved = [...items];
  moved.splice(to, 0, ...moved.splice(from, 1));
  return moved;
}
