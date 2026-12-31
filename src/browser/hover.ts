/** A mouse that only passes a picture is away before this time. */
export const DELAY_MS = 300;
/** The way from one picture to the next takes less than this. Then the next one opens without the delay. */
export const GRACE_MS = 300;

/** A small window makes it smaller. The height follows from the picture. */
const WIDTH_PX = 500;
/** Between the picture and the preview. The status dot is a little wider than the picture. */
const GAP_PX = 12;
/** Between the preview and the edge of the window. */
const MARGIN_PX = 12;

/** Decides when a preview is open. It has no DOM, so that a test can run it. `T` is what the mouse can be over. */
export class Hover<T> {
  private readonly show: (target: T | undefined) => void;
  private over: T | undefined;
  private isOpen = false;
  /** The last time when the mouse left a target with an open preview. */
  private leftAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** `show` gets undefined when the preview closes. */
  constructor(show: (target: T | undefined) => void) {
    this.show = show;
  }

  /** Takes what is under the mouse, or undefined. The same target again changes nothing. */
  move(target: T | undefined): void {
    if (target === this.over) return;
    if (this.isOpen) this.leftAt = Date.now();
    this.stop();
    this.over = target;
    if (target === undefined) return;
    if (Date.now() - this.leftAt < GRACE_MS) this.open(target);
    else this.timer = setTimeout(() => this.open(target), DELAY_MS);
  }

  /** For a click or a scroll. The same target opens again only after the mouse has left it. */
  close(): void {
    this.leftAt = -Infinity;
    this.stop();
  }

  private open(target: T): void {
    this.isOpen = true;
    this.show(target);
  }

  private stop(): void {
    clearTimeout(this.timer);
    if (this.isOpen) this.show(undefined);
    this.isOpen = false;
  }
}

interface Size {
  width: number;
  height: number;
}

/**
 * Puts the preview to the right of the avatar, in the ratio of the picture. It moves up or gets smaller, so that all of
 * it is in the window.
 */
export function placePreview(avatar: { right: number; top: number }, picture: Size, window: Size): { left: number; top: number } & Size {
  const left = Math.round(avatar.right + GAP_PX);
  const ratio = picture.height / picture.width;
  const width = Math.max(0, Math.min(WIDTH_PX, window.width - left - MARGIN_PX, (window.height - 2 * MARGIN_PX) / ratio));
  const height = Math.round(width * ratio);
  const top = Math.max(MARGIN_PX, Math.min(Math.round(avatar.top), window.height - MARGIN_PX - height));
  return { left, top, width: Math.round(width), height };
}
