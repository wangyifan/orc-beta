/** A rectangle in the window, in pixels. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Selected {
  /** The first and the last selected line. */
  first: Box;
  last: Box;
  /** True if the user has selected from the end to the start, so the mouse is at the start. */
  isBackward: boolean;
}

/** The distance between the button and the selected text. */
const GAP_PX = 4;

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const contains = (a: Box, b: Box) => a.left <= b.left && a.top <= b.top && a.right >= b.right && a.bottom >= b.bottom;

/**
 * Finds the place for the button of a selection: next to its end if the line is free there, or else below or above it.
 * The first place counts that lies on no line of `texts`. If there is none, the button covers a line next to the
 * selection, but never a selected one. `bounds` is the visible part of the chat.
 */
export function placeButton({ first, last, isBackward }: Selected, texts: Box[], { width, height }: { width: number; height: number }, bounds: Box): { left: number; top: number } {
  const at = (left: number, top: number): Box => {
    const inside = Math.max(bounds.left, Math.min(left, bounds.right - width));
    return { left: inside, top, right: inside + width, bottom: top + height };
  };
  const next = at(last.right + GAP_PX, (last.top + last.bottom - height) / 2);
  const isNext = next.left >= last.right;
  const below = at(last.right - width, last.bottom + GAP_PX);
  const above = at(first.left, first.top - height - GAP_PX);
  const sides = isBackward ? [above, below] : [below, above];
  const places = [...(isNext && !isBackward ? [next] : []), ...sides].filter((place) => contains(bounds, place));
  const { left, top } = places.find((place) => !texts.some((text) => overlaps(place, text))) ?? places.find((place) => place !== next) ?? places[0] ?? sides[0]!;
  return { left, top };
}
