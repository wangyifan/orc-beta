import { h } from "./dom.ts";
import { chatWidth, HALF, shareAt, ShareChoice, shownShare } from "./share.ts";

/** One press of an arrow key. */
const STEP_PX = 16;

/** Not in the columns: each view has new ones, and a choice that is not saved has to stay. */
const choice = new ShareChoice();

interface Drag {
  /** From the line to the pointer. */
  grip: number;
  /** The share before the drag. */
  start: number;
  /** The place of the pointer in the window. Undefined before the first move. */
  x: number | undefined;
}

/** Two columns with a line between them that the user can move. The style sheet decides if there is a place for both. */
export class Columns {
  readonly element: HTMLElement;
  private readonly chat: HTMLElement;
  private readonly divider = h("div", {
    class: "divider",
    role: "separator",
    tabIndex: 0,
    title: "Drag to change the width. A double click makes both sides equal.",
    "aria-orientation": "vertical",
    "aria-label": "Width of the chat",
  });
  /** Runs a change of the width. The user must not lose the line that they read. */
  private readonly keep: (change: () => void) => void;
  private readonly observer = new ResizeObserver(() => this.tellValue());
  private share = choice.value;
  private drag: Drag | undefined;
  private frame: number | undefined;
  /** Removes the listener of one drag. */
  private listening = new AbortController();

  constructor(chat: HTMLElement, other: HTMLElement, keep: (change: () => void) => void) {
    [this.chat, this.keep] = [chat, keep];
    this.element = h("div", { class: "columns" }, chat, this.divider, other);
    // Before the page has the columns, so they never show with another width.
    this.show();
    this.observer.observe(this.element);
    this.listen();
  }

  close(): void {
    this.end();
    this.observer.disconnect();
  }

  private listen(): void {
    const { divider } = this;
    // Otherwise a drag would select text, and a click would take the focus from the text field.
    divider.onmousedown = (event) => event.preventDefault();
    divider.onpointerdown = (event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      // The divider gets all moves until the button goes up, also from outside of the window.
      divider.setPointerCapture(event.pointerId);
      divider.classList.add("grabbed");
      this.drag = { grip: event.clientX - divider.getBoundingClientRect().left, start: this.share, x: undefined };
      // At the window and first: Escape must not also close or stop something else.
      this.listening = new AbortController();
      addEventListener("keydown", (event) => this.cancel(event), { signal: this.listening.signal, capture: true });
    };
    divider.onpointermove = (event) => {
      if (!this.drag) return;
      // The button went up in another window.
      if (event.buttons === 0) return this.finish();
      this.drag.x = event.clientX;
      this.frame ??= requestAnimationFrame(() => {
        this.frame = undefined;
        this.follow();
      });
    };
    // It comes after the button goes up, and also if the browser takes the pointer away.
    divider.onlostpointercapture = () => this.finish();
    divider.ondblclick = () => this.choose(HALF);
    divider.onkeydown = (event) => {
      const way = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (way === undefined || this.drag || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      const { width } = this.element.getBoundingClientRect();
      this.choose(shareAt(this.share * width + way * STEP_PX, width));
    };
  }

  /** Brings the line to the pointer. */
  private follow(): void {
    if (this.drag?.x === undefined) return;
    const { left, width } = this.element.getBoundingClientRect();
    const share = shareAt(this.drag.x - this.drag.grip - left, width);
    // At its limit, the line stays, and a choice from a wider window stays too.
    if (share !== shownShare(this.share, width)) this.move(share);
  }

  /** The line stays where it is, and the browser saves it. */
  private finish(): void {
    this.follow();
    const drag = this.end();
    if (drag && drag.start !== this.share) choice.save(this.share);
  }

  private cancel(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const drag = this.end();
    if (drag) this.move(drag.start);
  }

  private end(): Drag | undefined {
    const { drag } = this;
    this.drag = undefined;
    this.listening.abort();
    this.divider.classList.remove("grabbed");
    return drag;
  }

  private choose(share: number): void {
    this.move(share);
    choice.save(share);
  }

  private move(share: number): void {
    this.share = share;
    this.keep(() => this.show());
    this.tellValue();
  }

  /** Not with a variable: all rows and lines would inherit it, and the browser would look at the style of each one. */
  private show(): void {
    this.chat.style.flexBasis = chatWidth(this.share);
  }

  /** For a screen reader: the part of the chat in percent. */
  private tellValue(): void {
    const { width } = this.element.getBoundingClientRect();
    if (width > 0) this.divider.setAttribute("aria-valuenow", String(Math.round(shownShare(this.share, width) * 100)));
  }
}
