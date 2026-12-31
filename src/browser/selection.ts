import type { ChatQuote, ChatRow } from "../web/api.ts";
import { h } from "./dom.ts";
import { shownParts } from "./place.ts";
import { partOf } from "./quote-texts.ts";
import { type Box, placeButton } from "./selection-place.ts";

/** A phone can end the selection before the click of the same tap. */
const TAP_MS = 500;

interface Entry {
  item: ChatRow;
  element: HTMLElement;
}

interface Options {
  onQuote: (quote: ChatQuote) => void;
  /** Runs when no text of the chat is selected any more. */
  onEnd: () => void;
}

/**
 * The button "Quote" for a selected part of a message. With a mouse, it stands next to the selection. With a finger, it
 * stands above the text field, because the menu of the phone is next to the selection. The style sheet shows one of both.
 */
export class SelectedPart {
  private readonly scroller: HTMLElement;
  private readonly rows: HTMLElement;
  private readonly entries: () => Iterable<Entry>;
  private readonly options: Options;
  private readonly near = this.button("quote-near");
  /** For the line above the text field. */
  readonly inLine = this.button("quote-line");
  /** The selected text, and the message that has it. */
  private found: { quote: ChatQuote; message: HTMLElement } | undefined;
  /** True while the mouse selects. */
  private isSelecting = false;
  /** True between a press on the button and its click. */
  private isPressed = false;
  private wasActive = false;
  private frame: number | undefined;
  private readonly observer = new ResizeObserver(() => this.place());
  private readonly closed = new AbortController();

  /** `rows` has the messages, and `scroller` scrolls them. */
  constructor(scroller: HTMLElement, rows: HTMLElement, entries: () => Iterable<Entry>, options: Options) {
    [this.scroller, this.rows, this.entries, this.options] = [scroller, rows, entries, options];
    scroller.append(this.near);
    // A row above the selection can get another height.
    for (const element of [scroller, rows]) this.observer.observe(element);
    const { signal } = this.closed;
    document.addEventListener("selectionchange", () => this.refresh(), { signal });
    const isButton = (target: EventTarget | null) => target === this.near || target === this.inLine;
    const down = ({ pointerType, button, target }: PointerEvent) => {
      // The end of a click with the right button can go to the menu of the browser.
      if (pointerType === "touch" || button !== 0 || isButton(target)) return;
      this.isSelecting = true;
      this.refresh();
    };
    const up = () => {
      this.isSelecting = false;
      this.refresh();
      if (this.isPressed) setTimeout(() => this.release(), TAP_MS);
    };
    document.addEventListener("pointerdown", down, { signal, capture: true });
    for (const name of ["pointerup", "pointercancel"] as const) document.addEventListener(name, up, { signal, capture: true });
  }

  /** True while a text of the chat is selected. News must not move it. */
  get isActive(): boolean {
    const selection = getSelection();
    return selection !== null && selection.rangeCount > 0 && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(this.rows);
  }

  close(): void {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.closed.abort();
  }

  private button(name: string): HTMLButtonElement {
    const button = h("button", { type: "button", class: name, title: "Quote the selected text", hidden: true }, "Quote");
    button.onpointerdown = () => (this.isPressed = true);
    // The selection and the focus stay until the click.
    button.onmousedown = (event) => event.preventDefault();
    button.onclick = () => {
      const { found } = this;
      this.isPressed = false;
      getSelection()?.removeAllRanges();
      this.show(undefined);
      if (found) this.options.onQuote(found.quote);
      this.refresh();
    };
    return button;
  }

  private release(): void {
    this.isPressed = false;
    this.refresh();
  }

  /** Reads the selection in the next frame. A drag changes it many times in one frame. */
  private refresh(): void {
    this.frame ??= requestAnimationFrame(() => {
      this.frame = undefined;
      if (this.isPressed) return;
      const { isActive } = this;
      this.show(isActive && !this.isSelecting ? this.read() : undefined);
      if (this.wasActive && !isActive) this.options.onEnd();
      this.wasActive = isActive;
    });
  }

  private show(found: typeof this.found): void {
    this.found = found;
    this.near.hidden = this.inLine.hidden = found === undefined;
    this.place();
  }

  /** Returns the selected text if it is a part of one message. */
  private read(): typeof this.found {
    const selection = getSelection()!;
    const range = selection.getRangeAt(0);
    // Three clicks on the last paragraph of a message select it up to the start of the next one, which has no selected line then.
    const [entry, ...more] = [...this.entries()].filter(({ element }) => range.intersectsNode(element) && linesOf(element, range).length > 0);
    if (!entry || more.length > 0 || this.leavesChat(range)) return undefined;
    const quote = partOf(entry.item, selection.toString());
    return quote && { quote, message: entry.element };
  }

  /** True if a text above or below the messages is selected too. */
  private leavesChat(range: Range): boolean {
    const common = range.commonAncestorContainer;
    if (this.rows.contains(common)) return false;
    const [before, after] = [range.cloneRange(), range.cloneRange()];
    // If the selection does not begin before the messages, this range gets empty. The same for its end.
    before.setEndBefore(this.rows);
    after.setStartAfter(this.rows);
    return [before, after].some((part) => !part.collapsed && linesOf(common, part).length > 0);
  }

  private place(): void {
    const { near, scroller, rows, found } = this;
    // Its size is 0 on a device without a mouse.
    if (!found || near.offsetWidth === 0 || !this.isActive) return;
    const selection = getSelection()!;
    const range = selection.getRangeAt(0);
    const lines = linesOf(found.message, range);
    const [first, last] = [lines[0], lines.at(-1)];
    if (!first || !last) return;
    const view = scroller.getBoundingClientRect();
    const { left, right } = rows.getBoundingClientRect();
    const size = { width: near.offsetWidth, height: near.offsetHeight };
    const isBackward = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
    const place = placeButton({ first, last, isBackward }, this.visibleTexts(view), size, { left, right, top: view.top, bottom: view.bottom });
    near.style.left = `${place.left - view.left + scroller.scrollLeft}px`;
    near.style.top = `${place.top - view.top + scroller.scrollTop}px`;
  }

  /** The lines of text and the pictures that are on the screen. */
  private visibleTexts({ top, bottom }: DOMRect): Box[] {
    const boxes: Box[] = [];
    for (const { element } of this.entries()) {
      const box = element.getBoundingClientRect();
      if (box.bottom < top) continue;
      if (box.top > bottom) break;
      boxes.push(...linesOf(element), ...Array.from(element.querySelectorAll("img"), (image) => image.getBoundingClientRect()));
    }
    return boxes;
  }
}

/** The lines of text that somebody can see in a message, or only their selected parts. */
function linesOf(message: Node, selected?: Range): Box[] {
  const lines: Box[] = [];
  const range = document.createRange();
  for (const node of shownParts(message, "img, .quote, .below")) {
    if (!(node instanceof Text) || selected?.intersectsNode(node) === false) continue;
    range.selectNodeContents(node);
    if (selected?.startContainer === node) range.setStart(node, selected.startOffset);
    if (selected?.endContainer === node) range.setEnd(node, selected.endOffset);
    lines.push(...[...range.getClientRects()].filter(({ width }) => width > 0));
  }
  return lines;
}
