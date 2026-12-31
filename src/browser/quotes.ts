import type { ChatQuote } from "../web/api.ts";
import { shortQuote } from "../web/quotes.ts";
import { h } from "./dom.ts";
import { icon } from "./icons.ts";
import { shownParts } from "./place.ts";
import { findPart, whenText } from "./quote-texts.ts";

/** What the page calls the authors of the messages of a chat. "agent" is the session itself. */
export type Names = Record<ChatQuote["from"], string>;
export const namesOf = (agent: string, lead = "Lead"): Names => ({ agent, lead, user: "You", orc: "orc" });
const EXTENTS: Record<ChatQuote["extent"], string> = { all: "", start: "first 2,000 characters", part: "a part" };
/** How long the chat marks the message after a jump. The style sheet has the same time. */
const MARK_MS = 2_000;

/** The button at the corner of a message. */
export function quoteButton(onQuote: () => void): HTMLButtonElement {
  return h("button", { type: "button", class: "quote", "aria-label": "Quote this message", title: "Quote this message", onclick: onQuote }, icon("reply"));
}

/** Who wrote the message, and when. */
function headOf({ from, time }: ChatQuote, names: Names, ...more: HTMLElement[]): HTMLElement {
  return h("span", { class: "head" }, icon("reply"), h("b", {}, names[from]), h("span", {}, whenText(time, new Date())), ...more);
}

/** A quote above the text of a message. A click shows the original, which can be in another chat. */
export function quoteBlock(quote: ChatQuote, names: Names, title: string, onJump: () => void): HTMLElement {
  return h("button", { type: "button", class: "quoted", title, onclick: onJump }, headOf(quote, names), h("span", { class: "text" }, quote.text));
}

/** The quotes of the next prompt, above the text field. */
export class QuoteField {
  readonly element = h("ul", { class: "quotes", "aria-label": "Quotes" });
  private items: ChatQuote[] = [];
  private agent = "";
  private readonly onRemove: () => void;

  /** `onRemove` runs after the user has removed a quote. */
  constructor(onRemove: () => void) {
    this.onRemove = onRemove;
  }

  get isEmpty(): boolean {
    return this.items.length === 0;
  }

  get all(): ChatQuote[] {
    return [...this.items];
  }

  /** The name of the session, which stands at its answers. */
  rename(agent: string): void {
    this.agent = agent;
    this.show();
  }

  add(quote: ChatQuote): void {
    const isSame = ({ from, time, text }: ChatQuote) => from === quote.from && time === quote.time && text === quote.text;
    // A second click on the same button adds nothing.
    if (!this.items.some(isSame)) this.items.push(quote);
    this.show();
    this.element.scrollTop = this.element.scrollHeight;
  }

  /** Brings back the quotes of a prompt that did not go out, before those that the user has added since then. */
  putBack(quotes: ChatQuote[]): void {
    this.items.unshift(...quotes);
    this.show();
  }

  clear(): void {
    this.items = [];
    this.show();
  }

  private show(): void {
    this.element.replaceChildren(...this.items.map((quote) => this.chip(quote)));
  }

  private chip(quote: ChatQuote): HTMLElement {
    const remove = h("button", { type: "button", "aria-label": "Remove the quote", title: "Remove" }, icon("close"));
    remove.onclick = () => {
      this.items = this.items.filter((item) => item !== quote);
      this.show();
      this.onRemove();
    };
    const extent = EXTENTS[quote.extent];
    return h("li", {}, headOf(quote, namesOf(this.agent), ...(extent === "" ? [] : [h("i", {}, extent)])), h("span", { class: "text" }, shortQuote(quote).text), remove);
  }
}

/** A finger has no pointer that rests on a message. So a tap shows the button of the message, and the next tap hides it. */
export class TappedMessage {
  private readonly rows: HTMLElement;
  private tapped: Element | undefined;

  constructor(rows: HTMLElement) {
    this.rows = rows;
    rows.addEventListener("click", (event) => this.tap(event.target));
  }

  private tap(target: EventTarget | null): void {
    if (!matchMedia("(hover: none)").matches || !(target instanceof Element) || target.closest("a, button, summary")) return;
    // This tap has ended a long press.
    if (getSelection()?.isCollapsed === false) return;
    const row = [...this.rows.children].find((row) => row.contains(target));
    const isSame = row === this.tapped;
    this.tapped?.classList.remove("tapped");
    this.tapped = isSame ? undefined : row;
    this.tapped?.classList.add("tapped");
  }
}

/** Scrolls to the message of a quote and marks it for a moment. */
export function showMessage(scroller: HTMLElement, message: HTMLElement, quote: ChatQuote): void {
  const [view, whole] = [scroller.getBoundingClientRect(), message.getBoundingClientRect()];
  // In a long message, the quoted part can be some screens below the start.
  const box = (quote.extent === "part" && whole.height > view.height && boxOfPart(message, quote.text)) || whole;
  // A message that is higher than the view begins below its top edge.
  scroller.scrollTop += box.top - view.top - Math.max(32, (view.height - box.height) / 2);
  message.tabIndex = -1;
  message.focus({ preventScroll: true });
  message.classList.remove("marked");
  // Reads the layout, so that the mark of a second click begins again.
  void message.offsetWidth;
  message.classList.add("marked");
  setTimeout(() => message.classList.remove("marked"), MARK_MS);
}

function boxOfPart(message: HTMLElement, text: string): DOMRect | undefined {
  const nodes = [...shownParts(message, "img")].filter((part) => part instanceof Text);
  const place = findPart(nodes.map(({ data }) => data), text);
  if (!place) return undefined;
  const range = document.createRange();
  range.setStart(nodes[place.index]!, place.offset);
  range.setEnd(nodes[place.index]!, place.offset + 1);
  return range.getBoundingClientRect();
}
