import { h } from "./dom.ts";
import { icon } from "./icons.ts";

/** A rest of this size is a rounding error or the space below the last line. */
const NEAR_END_PX = 4;
/** One step leaves a part of the old view, so that the user does not lose the line. */
const STEP = 0.75;

/** Puts a button below an element that scrolls down or to the right, as long as there is more to see. Phones show no scrollbar. */
export function withMore(scroller: HTMLElement, label: string, direction: "down" | "right" = "down"): HTMLElement {
  const isDown = direction === "down";
  // The keyboard and a screen reader reach the hidden part without this button.
  const more = h("button", { type: "button", class: "below", tabIndex: -1, "aria-hidden": "true", hidden: true }, icon(direction), label);
  const restOf = ({ scrollHeight, scrollTop, clientHeight, scrollWidth, scrollLeft, clientWidth }: HTMLElement) =>
    isDown ? scrollHeight - scrollTop - clientHeight : scrollWidth - scrollLeft - clientWidth;
  const show = () => (more.hidden = restOf(scroller) <= NEAR_END_PX);
  more.onclick = () => scroller.scrollBy(isDown ? { top: scroller.clientHeight * STEP } : { left: scroller.clientWidth * STEP });
  scroller.addEventListener("scroll", show, { passive: true });
  // The children too: a font that loads late changes their height, but not that of the scroller.
  const observer = new ResizeObserver(show);
  for (const element of [scroller, ...scroller.children]) observer.observe(element);
  return h("div", { class: "scroller" }, scroller, more);
}
