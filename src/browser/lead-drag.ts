import { h } from "./dom.ts";
import { type Block, landingOf, limitOffset, moveItem, Press, scrollSpeed, shiftOf, slotOf } from "./drag.ts";

interface Hooks {
  /** A press is now a drag. The list can draw for the last time before it. */
  start(): void;
  /** The user has put a lead into another place. The names have the new order. */
  drop(domain: string, domains: string[]): void;
  /** The press or the drag is over, and the order is the same. */
  rest(): void;
}

interface Held {
  /** The rows of each lead, with its open workers. */
  groups: { domain: string; rows: HTMLElement[] }[];
  blocks: Block[];
  from: number;
  to: number;
  /** Where the drag began: in the list, and in the window. */
  start: { inList: number; y: number };
  /** As high as the list. Without it, the list could get shorter while its rows move, and then it would jump. */
  track: HTMLElement;
  /** Shows where the lead lands. */
  slot: HTMLElement;
}

/**
 * Lets the user drag a lead to another place. The rows only look moved until the end, and the list must not draw while
 * `isHolding` is true. So an update cannot take the row away from the finger: iOS and Chromium send the moves of a
 * finger to the element of its start.
 */
export class LeadDrag {
  private readonly rows: HTMLElement;
  private readonly hooks: Hooks;
  private readonly press = new Press(() => this.begin());
  private pointer: { id: number; isMouse: boolean; domain: string; y: number } | undefined;
  private held: Held | undefined;
  /** Removes the listeners of one press. */
  private listening = new AbortController();

  /** `rows` has the leads, and it scrolls. */
  constructor(rows: HTMLElement, hooks: Hooks) {
    this.rows = rows;
    this.hooks = hooks;
    rows.addEventListener("pointerdown", (event) => this.down(event));
    // Not passive, and there from the start: otherwise the browser can scroll before it asks.
    rows.addEventListener("touchmove", (event) => this.held && event.cancelable && event.preventDefault(), { passive: false });
    rows.addEventListener("scroll", () => this.draw());
    // The browser would drag the link of the row.
    rows.addEventListener("dragstart", (event) => event.preventDefault());
    // A long press opens the menu of the link. The right button of a mouse still does.
    rows.addEventListener("contextmenu", (event) => (this.held || this.pointer?.isMouse === false) && event.preventDefault());
    rows.addEventListener("click", (event) => this.click(event), true);
  }

  get isHolding(): boolean {
    return this.held !== undefined || (this.pointer?.isMouse === false && this.press.isWaiting);
  }

  private down(event: PointerEvent): void {
    // A second finger changes nothing.
    if (!event.isPrimary) return;
    this.finish();
    const domain = (event.target as Element).closest<HTMLElement>(".lead")?.dataset.domain;
    // Also for a worker, so that its click counts after a drag of a lead.
    this.press.hasDragged = false;
    if (domain === undefined || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const isMouse = event.pointerType === "mouse";
    this.pointer = { id: event.pointerId, isMouse, domain, y: event.clientY };
    this.press.down(event, isMouse);
    const { signal } = (this.listening = new AbortController());
    addEventListener("pointermove", (event) => this.move(event), { signal });
    addEventListener("pointerup", (event) => event.pointerId === this.pointer?.id && this.finish(true), { signal });
    addEventListener("pointercancel", (event) => event.pointerId === this.pointer?.id && this.finish(), { signal });
    // At the window and first: with the focus in a terminal, Escape would stop the turn of an agent.
    addEventListener("keydown", (event) => this.key(event), { signal, capture: true });
  }

  private move(event: PointerEvent): void {
    if (event.pointerId !== this.pointer?.id) return;
    // The button went up in another window.
    if (this.pointer.isMouse && event.buttons === 0) return this.finish();
    this.pointer.y = event.clientY;
    this.press.move(event);
    this.draw();
  }

  private key(event: KeyboardEvent): void {
    // Also after the first Escape, because a key that is down repeats.
    if (event.key !== "Escape" || !this.press.hasDragged) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!this.held) return;
    this.release();
    this.hooks.rest();
  }

  /** The click after a drag, also after one that ended with Escape. The keyboard has a detail of 0. */
  private click(event: MouseEvent): void {
    if (!this.press.hasDragged || event.detail === 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  private begin(): void {
    const { pointer, rows } = this;
    if (!pointer) return;
    if (pointer.isMouse) this.hooks.start();
    const groups: Held["groups"] = [];
    for (const row of rows.children as HTMLCollectionOf<HTMLElement>) {
      if (row.dataset.domain !== undefined) groups.push({ domain: row.dataset.domain, rows: [row] });
      else groups.at(-1)?.rows.push(row);
    }
    // The lead can have gone away since the press.
    const from = groups.findIndex(({ domain }) => domain === pointer.domain);
    if (from < 0) return;
    // Not "offsetTop", because the rows have parts of a pixel.
    const blocks = groups.map(({ rows }) => {
      const { top } = rows[0]!.getBoundingClientRect();
      return { top: this.inList(top), height: rows.at(-1)!.getBoundingClientRect().bottom - top };
    });
    const slot = h("div", { class: "slot" });
    slot.style.height = `${blocks[from]!.height}px`;
    const track = h("div", { class: "track", "aria-hidden": "true" }, slot);
    track.style.height = `${blocks.at(-1)!.top + blocks.at(-1)!.height}px`;
    rows.append(track);
    rows.classList.add("dragging");
    for (const row of groups[from]!.rows) row.classList.add("grabbed");
    groups[from]!.rows[0]!.style.setProperty("--grabbed", `${blocks[from]!.height}px`);
    // The rows get all events of the pointer now, so no other part of the page reacts to it.
    rows.setPointerCapture(pointer.id);
    this.held = { groups, blocks, from, to: from, start: { inList: this.inList(pointer.y), y: pointer.y }, track, slot };
    this.draw();
    this.scroll(performance.now());
  }

  /** The place in the list, which does not depend on how far it is scrolled. */
  private inList(y: number): number {
    return y - this.rows.getBoundingClientRect().top + this.rows.scrollTop;
  }

  private draw(): void {
    const { held, pointer } = this;
    if (!held || !pointer) return;
    const { groups, blocks, from, start, slot } = held;
    const offset = limitOffset(blocks, from, this.inList(pointer.y) - start.inList);
    held.to = landingOf(blocks, from, offset);
    slot.style.top = `${slotOf(blocks, from, held.to)}px`;
    groups.forEach(({ rows }, i) => {
      const way = i === from ? offset : shiftOf(blocks, from, held.to, i);
      for (const row of rows) row.style.transform = way === 0 ? "" : `translateY(${way}px)`;
    });
  }

  /** Runs with each frame of a drag, because a pointer that rests near an edge sends no events. */
  private scroll(last: number): void {
    requestAnimationFrame((now) => {
      const { held, pointer, rows } = this;
      if (!held || !pointer) return;
      const speed = scrollSpeed(pointer.y, held.start.y, rows.getBoundingClientRect());
      // After a pause of the page, one step must not jump over half of the list.
      if (speed !== 0) rows.scrollTop += (speed * Math.min(now - last, 50)) / 1000;
      this.scroll(now);
    });
  }

  /** Puts all rows back to where the list has them. */
  private release(): Held | undefined {
    const { held, rows } = this;
    if (!held) return undefined;
    this.held = undefined;
    held.track.remove();
    rows.classList.remove("dragging");
    for (const row of held.groups.flatMap(({ rows }) => rows)) {
      row.style.transform = "";
      row.style.removeProperty("--grabbed");
      row.classList.remove("grabbed");
    }
    return held;
  }

  private finish(isDrop = false): void {
    const { pointer } = this;
    if (!pointer) return;
    this.listening.abort();
    this.press.end();
    this.pointer = undefined;
    const held = this.release();
    if (held && isDrop && held.to !== held.from) {
      const { groups, from, to } = held;
      this.hooks.drop(pointer.domain, moveItem(groups.map(({ domain }) => domain), from, to));
    } else if (held || !pointer.isMouse) this.hooks.rest();
  }
}
