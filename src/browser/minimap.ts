import type { ChatRow } from "../web/api.ts";
import { h } from "./dom.ts";
import { Hover } from "./hover.ts";
import { shownParts } from "./place.ts";
import { blockOf, canScroll, type ChatView, firstLine, Hold, type Mark, marksOf, ownAbove, type Part, type Row } from "./strip.ts";

const PAINTS = ["text", "step", "block", "own"] as const satisfies Mark["paint"][];

interface Entry {
  item: ChatRow;
  element: HTMLElement;
}
type PlacedRow = Row & Entry;

interface Options {
  isOn: boolean;
  /** Runs when the size of the chat changes, and says if there is a place for the strip. */
  onPlace: (hasPlace: boolean) => void;
}

/**
 * The whole conversation in small, at the right side of the chat. The style sheet decides if there is a place for it.
 * The user can switch it off. Then the element still tells about the place, but it is empty and does no work.
 *
 * The strip is in the element that scrolls, and stays at its place there ("position: sticky"). So the wheel over the strip
 * scrolls the chat without any code, and the strip never covers the scrollbar.
 */
export class Minimap {
  private readonly scroller: HTMLElement;
  private readonly chat: HTMLElement;
  private readonly entries: () => Iterable<Entry>;
  private readonly canvas = h("canvas");
  private readonly block = h("div", { class: "window" });
  private readonly tipText = h("span");
  private readonly tipTime = h("small");
  private readonly tip = h("div", { class: "tip", hidden: true }, this.tipText, this.tipTime);
  /** They get their colors from the style sheet, and the canvas takes them from here. */
  private readonly samples = PAINTS.map((paint) => h("i", { class: paint, hidden: true }));
  private readonly strip = h("div", { class: "strip" }, this.canvas, this.block, ...this.samples);
  private readonly element = h("div", { class: "minimap", "aria-hidden": "true" }, this.strip, this.tip);
  /** The parts of each row. They stay the same as long as the row keeps its size. */
  private readonly parts = new WeakMap<HTMLElement, { width: number; height: number; parts: Part[] }>();
  private readonly observer: ResizeObserver;
  /** Ends all listeners outside of the strip. */
  private readonly end = new AbortController();
  private readonly hover = new Hover<ChatRow>((row) => this.showTip(row));
  private isOn: boolean;
  private rows: PlacedRow[] = [];
  private view: ChatView = { height: 0, content: 0, scroll: 0 };
  private colors: Record<Mark["paint"], string> | undefined;
  private frame: number | undefined;
  private hold: Hold | undefined;
  /** The place of the mouse in the strip. */
  private mouse = 0;

  /** `scroller` has the chat and scrolls it. `entries` returns the rows in their order. */
  constructor(scroller: HTMLElement, chat: HTMLElement, entries: () => Iterable<Entry>, { isOn, onPlace }: Options) {
    [this.scroller, this.chat, this.entries] = [scroller, chat, entries];
    this.isOn = isOn;
    this.element.classList.toggle("off", !isOn);
    scroller.prepend(this.element);
    this.observer = new ResizeObserver(() => {
      onPlace(this.element.clientWidth > 0);
      if (!this.isOn) return;
      // Before the page paints. The element that scrolls has no size that a style could take over.
      this.strip.style.height = `${scroller.clientHeight}px`;
      this.refresh();
    });
    // All that changes the height of a row changes the height of the chat: a tool call that opens, a font or a picture.
    for (const element of [scroller, chat, this.element, this.strip]) this.observer.observe(element);
    scroller.addEventListener("scroll", () => this.moveBlock(), { passive: true });
    this.listen();
    this.followTheme();
  }

  /** True while the user holds the block. */
  get isHeld(): boolean {
    return this.hold !== undefined;
  }

  /** Also changes the width of the chat. */
  switch(isOn: boolean): void {
    this.isOn = isOn;
    this.element.classList.toggle("off", !isOn);
    if (!isOn) this.hover.close();
    this.refresh();
  }

  /** Draws the strip in the next frame. A hidden page draws when the user comes back. */
  refresh(): void {
    if (!this.isOn) return;
    this.frame ??= requestAnimationFrame(() => {
      this.frame = undefined;
      this.draw();
    });
  }

  close(): void {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.end.abort();
    this.hover.close();
  }

  private listen(): void {
    const { strip } = this;
    const placeOf = ({ clientY }: MouseEvent) => clientY - strip.getBoundingClientRect().top;
    // Otherwise a drag would select text, and a click would take the focus from the text field.
    strip.onmousedown = (event) => event.preventDefault();
    strip.onpointerdown = (event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      this.hover.close();
      // The strip gets all moves until the button goes up, also from outside.
      strip.setPointerCapture(event.pointerId);
      this.readView();
      this.hold = new Hold(placeOf(event), this.view);
      strip.classList.add("grabbed");
      this.scrollTo(this.hold.scroll);
    };
    strip.onpointermove = (event) => {
      if (this.hold) {
        this.hold.move(placeOf(event), this.view);
        this.scrollTo(this.hold.scroll);
      } else if (event.pointerType === "mouse") {
        this.mouse = placeOf(event);
        this.point();
      }
    };
    strip.onpointerleave = () => this.hover.move(undefined);
    // It comes after the button goes up, and also if the browser takes the pointer away.
    strip.onlostpointercapture = () => {
      const { hold } = this;
      this.hold = undefined;
      strip.classList.remove("grabbed");
      if (hold?.click !== undefined) this.scrollTo(hold.click);
      // The chat did not follow its end during the drag.
      else if (hold?.isAtEnd) this.scrollTo(this.scroller.scrollHeight);
    };
  }

  /** The page changes its theme with a style of the root element, or with the system. */
  private followTheme(): void {
    const refresh = () => {
      this.colors = undefined;
      this.refresh();
    };
    const { signal } = this.end;
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", refresh, { signal });
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, { attributeFilter: ["style"] });
    signal.addEventListener("abort", () => observer.disconnect());
    // A window on another screen can have other pixels.
    addEventListener("resize", () => this.refresh(), { signal });
  }

  private scrollTo(top: number): void {
    this.scroller.scrollTop = top;
  }

  private readView(): void {
    const { clientHeight: height, scrollHeight: content, scrollTop: scroll } = this.scroller;
    this.view = { height, content, scroll };
  }

  /** Runs for each scroll, so it reads only one number. */
  private moveBlock(): void {
    if (!this.isOn) return;
    this.view.scroll = this.scroller.scrollTop;
    this.showBlock();
  }

  private showBlock(): void {
    if (!canScroll(this.view)) return;
    const { top, height } = blockOf(this.view);
    this.block.style.transform = `translateY(${top}px)`;
    this.block.style.height = `${height}px`;
  }

  private draw(): void {
    const { strip, canvas, chat } = this;
    const width = strip.clientWidth;
    // The strip is off or has no place, or the page does not have the chat yet. The observer tells when this changes.
    if (width === 0) return;
    this.readView();
    const isNeeded = canScroll(this.view);
    strip.classList.toggle("idle", !isNeeded);
    if (!isNeeded) {
      this.rows = [];
      return this.point();
    }
    this.showBlock();
    const { height, content, scroll } = this.view;
    const start = this.scroller.getBoundingClientRect().top - scroll;
    this.rows = Array.from(this.entries(), ({ item, element }) => {
      const box = element.getBoundingClientRect();
      return { item, element, kind: kindOf(item), top: box.top - start, height: box.height, width: box.width };
    });
    const marks = marksOf(this.rows, (row) => this.partsOf(row), { x: width / chat.clientWidth, y: height / content }, width);
    this.colors ??= Object.fromEntries(PAINTS.map((paint, i) => [paint, getComputedStyle(this.samples[i]!).color])) as Record<Mark["paint"], string>;
    const ratio = devicePixelRatio;
    const size = { width: Math.round(width * ratio), height: Math.round(height * ratio) };
    if (canvas.width !== size.width || canvas.height !== size.height) Object.assign(canvas, size);
    const context = canvas.getContext("2d")!;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    for (const { paint, left, top, width, height } of marks) {
      context.fillStyle = this.colors[paint];
      context.fillRect(left, top, width, height);
    }
    this.point();
  }

  private partsOf({ element, width, height }: PlacedRow): Part[] {
    const known = this.parts.get(element);
    if (known?.width === width && known.height === height) return known.parts;
    const parts = readParts(element);
    this.parts.set(element, { width, height, parts });
    return parts;
  }

  /** Finds the message for the tooltip. The rows can also move under a mouse that rests. */
  private point(): void {
    if (this.hold || !this.strip.matches(":hover")) return this.hover.move(undefined);
    this.hover.move(ownAbove(this.rows, this.mouse, this.view)?.item);
    if (!this.tip.hidden) this.placeTip();
  }

  private showTip(row: ChatRow | undefined): void {
    this.tip.hidden = row?.kind !== "prompt";
    if (row?.kind !== "prompt") return;
    this.tipText.textContent = firstLine(row);
    this.tipTime.textContent = row.time === undefined ? "" : new Date(row.time).toLocaleString();
    this.placeTip();
  }

  private placeTip(): void {
    const top = Math.max(0, Math.min(this.mouse - this.tip.offsetHeight / 2, this.view.height - this.tip.offsetHeight));
    this.tip.style.transform = `translateY(${top}px)`;
  }
}

function kindOf(row: ChatRow): Row["kind"] {
  if (row.kind === "prompt") return row.from === "user" ? "own" : "answer";
  return row.kind === "answer" ? "answer" : "step";
}

/** Reads the lines and the blocks of a row from the page, from the top to the bottom. */
function readParts(row: HTMLElement): Part[] {
  const start = row.getBoundingClientRect();
  const parts: Part[] = [];
  const add = ({ left, top, width, height }: DOMRect, isBlock: boolean) => {
    if (width > 0 && height > 0) parts.push({ left: left - start.left, top: top - start.top, width, height, isBlock });
  };
  const range = document.createRange();
  for (const part of shownParts(row, "pre, table, img")) {
    if (part instanceof Text) {
      range.selectNodeContents(part);
      for (const box of range.getClientRects()) add(box, false);
    } else add(part.getBoundingClientRect(), true);
  }
  return joinLines(parts.sort((a, b) => a.top - b.top));
}

/** One line of text can have several nodes, for example with code or a bold word in it. */
function joinLines(parts: Part[]): Part[] {
  const joined: Part[] = [];
  for (const part of parts) {
    const last = joined.at(-1);
    if (last && !last.isBlock && !part.isBlock && part.top < last.top + last.height / 2) {
      const right = Math.max(last.left + last.width, part.left + part.width);
      last.left = Math.min(last.left, part.left);
      last.width = right - last.left;
    } else joined.push(part);
  }
  return joined;
}
