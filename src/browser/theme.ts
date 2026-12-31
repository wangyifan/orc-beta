export type Theme = "dark" | "light";

const KEY = "theme";

/**
 * The theme that the user has chosen, in `localStorage` for all tabs of the browser. Without a choice, the page follows
 * the system. `theme-early.ts` reads the same key before the first paint.
 */
export class ThemeChoice {
  /** Only if the browser does not save the choice. Then it is only for this page. */
  private unsaved: Theme | undefined;

  /** Undefined if the user has not chosen, or if the stored value is not one of orc. */
  get value(): Theme | undefined {
    if (this.unsaved) return this.unsaved;
    try {
      const stored = localStorage.getItem(KEY);
      return stored === "dark" || stored === "light" ? stored : undefined;
    } catch {
      return undefined;
    }
  }

  /** Returns the theme of the page. */
  shown(isSystemDark: boolean): Theme {
    return this.value ?? (isSystemDark ? "dark" : "light");
  }

  /** Chooses the theme that the page does not show now. */
  toggle(isSystemDark: boolean): void {
    const theme = other(this.shown(isSystemDark));
    try {
      localStorage.setItem(KEY, theme);
      this.unsaved = undefined;
    } catch {
      this.unsaved = theme;
    }
  }
}

export function other(theme: Theme): Theme {
  return theme === "dark" ? "light" : "dark";
}
