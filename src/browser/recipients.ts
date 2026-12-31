import type { DomainView } from "../web/api.ts";
import { Avatar } from "./avatar.ts";
import { h } from "./dom.ts";
import { icon } from "./icons.ts";
import { bestLead, findLeads, joinNames, type Mention, mentionAt, recipientLabel, withoutMention } from "./mention.ts";
import { listActionOf } from "./keys.ts";
import { isUnread } from "./results.ts";
import { dataOf, domainLabel, leadOf, statusText } from "./status.ts";

/** Free pixels between the list and the top of what the user sees. */
const MARGIN_PX = 8;

/** The leads that get the next message, above the text field. Without one, the present session gets it. */
export class Recipients {
  readonly element = h("div", { class: "recipients", hidden: true });
  private domains: DomainView[] = [];
  /** The ids of the domains. */
  private items: string[] = [];
  private readonly onChange: () => void;
  private readonly onRemove: () => void;

  /** `onChange` runs after each change, and `onRemove` after the user has removed one. */
  constructor(onChange: () => void, onRemove: () => void) {
    [this.onChange, this.onRemove] = [onChange, onRemove];
  }

  get all(): string[] {
    return [...this.items];
  }

  get isEmpty(): boolean {
    return this.items.length === 0;
  }

  /** What the page calls them, as a part of a sentence. */
  get names(): string {
    return joinNames(this.items.map((name) => recipientLabel(name, this.domains)));
  }

  /** Takes the present names of the leads. */
  update(domains: DomainView[]): void {
    const { names } = this;
    this.domains = domains;
    if (names !== this.names) this.show();
  }

  add(name: string): void {
    if (!this.items.includes(name)) this.set([...this.items, name]);
  }

  set(names: string[]): void {
    this.items = names;
    this.show();
  }

  private show(): void {
    const chips = this.items.map((name) => {
      const label = recipientLabel(name, this.domains);
      const remove = h("button", { type: "button", "aria-label": `Do not send to ${label}`, title: "Remove" }, icon("close"));
      remove.onclick = () => {
        this.set(this.items.filter((item) => item !== name));
        this.onRemove();
      };
      return h("li", {}, h("span", {}, label), remove);
    });
    this.element.replaceChildren(h("span", {}, "To:"), h("ul", { "aria-label": "Recipients" }, ...chips));
    this.element.hidden = this.isEmpty;
    this.onChange();
  }
}

let count = 0;

/**
 * The list of leads that "@" opens above the text field: a combobox with a listbox. The focus stays in the field. The
 * items keep their elements while the page updates, so that no click gets lost.
 */
export class LeadList {
  readonly element = h("ul", { class: "lead-list", role: "listbox", id: `leads-${++count}`, "aria-label": "Leads", hidden: true });
  private readonly text: HTMLTextAreaElement;
  private readonly onPick: (domain: string) => void;
  private readonly session: string;
  private domains: DomainView[] = [];
  private readonly options = new Map<string, { element: HTMLElement; avatar: Avatar; json: string }>();
  /** The leads in the list. Empty if it is closed. */
  private shown: string[] = [];
  private active: string | undefined;
  private mention: Mention | undefined;
  /** The place of an "@" whose list the user has closed with Escape. */
  private closed: number | undefined;

  constructor(text: HTMLTextAreaElement, session: string, onPick: (domain: string) => void) {
    [this.text, this.session, this.onPick] = [text, session, onPick];
    for (const [name, value] of Object.entries({ role: "combobox", "aria-autocomplete": "list", "aria-haspopup": "listbox", "aria-expanded": "false", "aria-controls": this.element.id })) {
      text.setAttribute(name, value);
    }
    text.addEventListener("input", () => this.refresh(true));
    // The cursor can leave the "@" without a new letter.
    for (const type of ["keyup", "click"]) text.addEventListener(type, () => this.refresh());
    text.addEventListener("blur", () => this.refresh());
    // The focus stays in the field. On a phone, its keyboard stays open.
    this.element.onmousedown = (event) => event.preventDefault();
  }

  get isOpen(): boolean {
    return this.shown.length > 0;
  }

  /** Takes the present leads. An open list keeps its selection. */
  update(domains: DomainView[]): void {
    this.domains = domains;
    this.refresh();
  }

  /** Returns true if the open list has used the key. */
  key(event: KeyboardEvent): boolean {
    const action = this.isOpen ? listActionOf(event) : undefined;
    if (action === undefined) return false;
    event.preventDefault();
    const { shown, active } = this;
    const place = shown.indexOf(active ?? "");
    if (action === "pick") this.pick(active);
    else if (action === "close") {
      this.closed = this.mention?.start;
      this.refresh();
    } else {
      this.choose(shown[(place + (action === "up" ? -1 : 1) + shown.length) % shown.length]);
      this.scrollToActive();
    }
    return true;
  }

  /** Only a new letter opens the list, so that a click into an old text does not. */
  private refresh(canOpen = false): void {
    const { text } = this;
    const hasCursor = document.activeElement === text && !text.readOnly && text.selectionStart === text.selectionEnd;
    this.mention = hasCursor ? mentionAt(text.value, text.selectionStart) : undefined;
    if (this.closed !== this.mention?.start) this.closed = undefined;
    const isPossible = this.mention !== undefined && this.closed === undefined && (canOpen || this.isOpen);
    const query = this.mention?.query ?? "";
    const leads = isPossible ? findLeads(this.domains, query, this.session) : [];
    const old = this.shown;
    this.shown = leads.map(({ name }) => name);
    this.element.hidden = !this.isOpen;
    text.setAttribute("aria-expanded", String(this.isOpen));
    if (old.join() !== this.shown.join() || leads.length === 0) this.element.replaceChildren(...leads.map(({ name }) => this.optionOf(name).element));
    for (const lead of leads) this.draw(lead);
    // Each new letter chooses again.
    this.choose(this.shown.includes(this.active ?? "") && !canOpen ? this.active : bestLead(leads, query)?.name);
    if (!this.isOpen) return;
    // A phone has its keyboard over the lower part of the page.
    const top = this.element.parentElement!.getBoundingClientRect().top - (visualViewport?.offsetTop ?? 0);
    this.element.style.setProperty("--room", `${Math.floor(top - MARGIN_PX)}px`);
    if (canOpen) this.scrollToActive();
  }

  private optionOf(name: string): { element: HTMLElement; avatar: Avatar; json: string } {
    let option = this.options.get(name);
    if (!option) {
      const element = h("li", { role: "option", id: `${this.element.id}-${name}` });
      element.onclick = () => this.pick(name);
      // Not "mouseenter": the list can open under a mouse that rests.
      element.onmousemove = () => this.choose(name);
      this.options.set(name, (option = { element, avatar: new Avatar(name), json: "" }));
    }
    return option;
  }

  private draw(domain: DomainView): void {
    const { name, displayName, avatar: version, avatarColor } = domain;
    const lead = leadOf(domain);
    const { element, avatar } = this.optionOf(name);
    const option = this.options.get(name)!;
    const data = dataOf(lead, isUnread(lead));
    const json = JSON.stringify([displayName, version, avatarColor, data, statusText(lead)]);
    if (json === option.json) return;
    option.json = json;
    avatar.update(version, avatarColor);
    element.dataset.status = String(data["data-status"]);
    if (lead.backgroundTasks) element.dataset.tasks = String(lead.backgroundTasks);
    else delete element.dataset.tasks;
    element.replaceChildren(avatar.element, h("span", { class: "name" }, domainLabel(domain), displayName !== undefined && h("small", {}, ` ${name}`)), " ", h("small", {}, statusText(lead)));
  }

  private choose(name: string | undefined): void {
    this.active = name;
    for (const [option, { element }] of this.options) element.setAttribute("aria-selected", String(option === name));
    if (name === undefined) this.text.removeAttribute("aria-activedescendant");
    else this.text.setAttribute("aria-activedescendant", this.optionOf(name).element.id);
  }

  /** Not `scrollIntoView`, which can also move the page of a phone. */
  private scrollToActive(): void {
    if (this.active === undefined) return;
    const { offsetTop, offsetHeight } = this.optionOf(this.active).element;
    const { scrollTop, clientHeight } = this.element;
    this.element.scrollTop = Math.max(offsetTop + offsetHeight - clientHeight, Math.min(scrollTop, offsetTop));
  }

  private pick(name: string | undefined): void {
    const { text, mention } = this;
    if (name === undefined || !mention) return;
    const { text: value, cursor } = withoutMention(text.value, mention);
    text.value = value;
    text.setSelectionRange(cursor, cursor);
    this.refresh();
    this.onPick(name);
  }
}
