import { h } from "./dom.ts";
import { icon } from "./icons.ts";
import { other, ThemeChoice, type Theme } from "./theme.ts";

/** The present theme and its icon. */
const ICONS = { dark: "moon", light: "sun" } as const;

/** Shows the theme of the page. The element is the button that switches between dark and light. */
export class ThemeButton {
  readonly element = h("button", { type: "button", class: "quiet theme", onclick: () => this.toggle() });
  private readonly choice = new ThemeChoice();
  private readonly system = matchMedia("(prefers-color-scheme: dark)");
  /** The color of the browser around the page, on a phone. */
  private readonly frame = h("meta", { name: "theme-color" });
  private shown: Theme | undefined;

  constructor() {
    document.head.append(this.frame);
    this.system.addEventListener("change", () => this.refresh());
    // Another tab changed the choice.
    addEventListener("storage", () => this.refresh());
    // The page can come back from the cache of the browser, and it heard nothing there.
    addEventListener("pageshow", () => this.refresh());
    this.refresh();
  }

  private toggle(): void {
    this.choice.toggle(this.system.matches);
    this.refresh();
  }

  private refresh(): void {
    // Empty: the style sheet follows the system.
    document.documentElement.style.colorScheme = this.choice.value ?? "";
    const theme = this.choice.shown(this.system.matches);
    if (theme === this.shown) return;
    this.shown = theme;
    this.frame.content = getComputedStyle(document.body).backgroundColor;
    const label = `Switch to the ${other(theme)} theme`;
    this.element.title = label;
    this.element.setAttribute("aria-label", label);
    this.element.replaceChildren(icon(ICONS[theme]));
  }
}
