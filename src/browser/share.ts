/** Neither column gets narrower than this. */
export const LEAST_PX = 360;
/** The part of the chat without a choice of the user. */
export const HALF = 0.5;

const KEY = "config-chat-share";

/** Returns the part of the width that the chat gets for a line at `x`. `width` is that of both columns. */
export function shareAt(x: number, width: number): number {
  return Math.max(LEAST_PX, Math.min(x, width - LEAST_PX)) / width;
}

/** The part that the page shows. A choice from a wide window can be too small or too large for this one. */
export function shownShare(share: number, width: number): number {
  return shareAt(share * width, width);
}

/** The same limits as a value for the style sheet. So a window that changes its size needs no script. */
export function chatWidth(share: number): string {
  return `clamp(${LEAST_PX}px, ${share * 100}%, 100% - ${LEAST_PX}px)`;
}

/** The part of the chat that the user has chosen, in `localStorage` for this browser. */
export class ShareChoice {
  /** Only if the browser does not save the choice. Then it is only for this page. */
  private unsaved: number | undefined;

  get value(): number {
    if (this.unsaved !== undefined) return this.unsaved;
    try {
      const stored = Number(localStorage.getItem(KEY));
      return stored > 0 && stored < 1 ? stored : HALF;
    } catch {
      return HALF;
    }
  }

  save(share: number): void {
    try {
      // The default is not a choice.
      if (share === HALF) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, String(share));
      this.unsaved = undefined;
    } catch {
      this.unsaved = share;
    }
  }
}
