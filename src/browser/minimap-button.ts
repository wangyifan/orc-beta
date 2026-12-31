import { h } from "./dom.ts";
import { icon } from "./icons.ts";

const KEY = "minimap";

/** If the user wants the minimap: one choice for all chats, in `localStorage` for all tabs of the browser. */
export class MinimapChoice {
  /** Only if the browser does not save the choice. Then it is only for this page. */
  private unsaved: boolean | undefined;

  get isOn(): boolean {
    if (this.unsaved !== undefined) return this.unsaved;
    try {
      return localStorage.getItem(KEY) !== "off";
    } catch {
      return true;
    }
  }

  toggle(): void {
    const isOn = !this.isOn;
    try {
      localStorage.setItem(KEY, isOn ? "on" : "off");
      this.unsaved = undefined;
    } catch {
      this.unsaved = isOn;
    }
  }
}

/** Not in the button: each session that the page opens has a new one, and a choice that is not saved has to stay. */
const choice = new MinimapChoice();

/** The element is the button that switches the minimap on and off. The chat shows it only if there is a place for the minimap. */
export class MinimapButton {
  readonly element = h("button", { type: "button", class: "quiet minimap-switch", "aria-label": "Minimap", hidden: true, onclick: () => this.toggle() });
  isOn = choice.isOn;
  private readonly changed: (isOn: boolean) => void;
  private readonly end = new AbortController();

  /** `changed` runs after each change of the choice, also in another tab. */
  constructor(changed: (isOn: boolean) => void) {
    this.changed = changed;
    // A click leaves the focus in the text field.
    this.element.onmousedown = (event) => event.preventDefault();
    const { signal } = this.end;
    // Another tab changed the choice, or the page comes back from the cache of the browser.
    for (const type of ["storage", "pageshow"]) addEventListener(type, () => this.refresh(), { signal });
    this.show();
  }

  close(): void {
    this.end.abort();
  }

  private toggle(): void {
    choice.toggle();
    this.refresh();
  }

  private refresh(): void {
    if (choice.isOn === this.isOn) return;
    this.isOn = choice.isOn;
    this.show();
    this.changed(this.isOn);
  }

  private show(): void {
    this.element.title = this.isOn ? "The minimap is on. It shows the whole chat at the right side." : "The minimap is off.";
    this.element.setAttribute("aria-pressed", String(this.isOn));
    this.element.replaceChildren(icon(this.isOn ? "minimap" : "minimapOff"));
  }
}
