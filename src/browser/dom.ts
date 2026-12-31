type Child = Node | string | false | undefined;
type Props = Record<string, unknown>;

/** Creates an element. Text goes in as text, never as HTML, so no transcript can add markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (name === "class") element.className = String(value);
    else if (name in element) (element as unknown as Props)[name] = value;
    else element.setAttribute(name, String(value));
  }
  element.append(...children.filter((child) => child !== undefined && child !== false));
  return element;
}

/** The part of a row that has the focus. */
interface Focus {
  element: Element;
  key: string;
  /** Its place among the parts of the row. */
  part: number;
  isVisible: boolean;
}

/** The parts of a row that can have the focus. */
function partsOf(row: HTMLElement): HTMLElement[] {
  const parts = "a, button, summary";
  return [...(row.matches(parts) ? [row] : []), ...row.querySelectorAll<HTMLElement>(parts)];
}

/** Shows a list. An item that did not change keeps its element, so a tap or an open detail survives an update. */
export class List<T> {
  readonly parent: HTMLElement;
  private readonly keyOf: (item: T) => string;
  private readonly render: (item: T) => HTMLElement;
  private shown = new Map<string, { item: T; json: string; element: HTMLElement }>();

  constructor(parent: HTMLElement, keyOf: (item: T) => string, render: (item: T) => HTMLElement) {
    this.parent = parent;
    this.keyOf = keyOf;
    this.render = render;
  }

  /** The items that the list shows, with their elements. */
  get entries(): Iterable<{ item: T; element: HTMLElement }> {
    return this.shown.values();
  }

  update(items: T[]): void {
    const focus = this.findFocus();
    const next: typeof this.shown = new Map();
    for (const item of items) {
      const key = this.keyOf(item);
      const old = this.shown.get(key);
      // The same object needs no comparison of its content. That matters for a long chat.
      const json = old?.item === item ? old.json : JSON.stringify(item);
      next.set(key, old?.json === json ? old : { item, json, element: this.render(item) });
    }
    for (const [key, { element }] of this.shown) if (next.get(key)?.element !== element) element.remove();
    let position = this.parent.firstElementChild;
    for (const { element } of next.values()) {
      if (element === position) position = position.nextElementSibling;
      else this.parent.insertBefore(element, position);
    }
    this.shown = next;
    if (focus && document.activeElement !== focus.element) this.bringBack(focus);
  }

  /** The browser drops the focus of an element that goes away, so the keyboard would start again at the top of the page. */
  private findFocus(): Focus | undefined {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement) || !this.parent.contains(element)) return undefined;
    for (const [key, row] of this.shown) {
      const part = partsOf(row.element).indexOf(element);
      if (part >= 0) return { element, key, part, isVisible: element.matches(":focus-visible") };
    }
    return undefined;
  }

  /** Gives the focus to the same part of the new row. If the row has fewer parts now, its last one gets it. */
  private bringBack({ key, part, isVisible }: Focus): void {
    const row = this.shown.get(key);
    const parts = row ? partsOf(row.element) : [];
    // `focusVisible` keeps the ring as it was. The types do not have it yet.
    const options: FocusOptions & { focusVisible: boolean } = { preventScroll: true, focusVisible: isVisible };
    (parts[part] ?? parts.at(-1))?.focus(options);
  }
}

/** Shows how long ago something was. `updateAges` keeps the text correct. */
export function age(since: string): HTMLElement {
  const element = h("time", { dateTime: since, title: new Date(since).toLocaleString() });
  element.textContent = ageText(since);
  return element;
}

export function updateAges(): void {
  for (const element of document.querySelectorAll("time")) element.textContent = ageText(element.dateTime);
}

function ageText(since: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 60 / 24)}d`;
}
