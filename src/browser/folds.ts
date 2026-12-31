/** After a click, the rows stay where they are for this time, so that a second click hits the same row. */
export const DOUBLE_CLICK_MS = 400;

/** The parts of the address that decide which rows show. */
interface Opened {
  domain: string;
  session?: string | undefined;
}

/**
 * Decides which leads show their workers. It has no DOM, so that a test can run it.
 *
 * The list follows the page, but not between the two clicks of a double click: the first click opens another page, and
 * the rows would move away from under the mouse. So the second click also finds the state from before the first one.
 */
export class Folds {
  private readonly redraw: () => void;
  /** What the user chose, by domain. It wins over the page. */
  private readonly choices = new Map<string, boolean>();
  private page: Opened = { domain: "" };
  /** The page that the list shows. It is older than `page` while a second click can come. */
  private listed = this.page;
  /** The row of the last click, while a second click can come. */
  private clicked: string | undefined;
  /** True while the button of the mouse is down. The browser sends no click if the row draws again in this time. */
  isPressed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** `redraw` runs when the list can show the present state again. */
  constructor(redraw: () => void) {
    this.redraw = redraw;
  }

  open(page: Opened): void {
    this.page = page;
    if (this.clicked === undefined) this.listed = page;
  }

  isOpen(domain: string): boolean {
    return this.choices.get(domain) ?? domain === this.listed.domain;
  }

  /** The session on the page. Its row shows also if its lead is folded. */
  get session(): string | undefined {
    return this.listed.session;
  }

  /**
   * Takes a click on a row. `domain` is the lead that a double click folds, or undefined if there is nothing to fold.
   * Returns true for the second click of a double click.
   */
  click(row: string, domain: string | undefined): boolean {
    this.isPressed = false;
    if (row !== this.clicked) {
      this.clicked = row;
      this.wait();
      return false;
    }
    if (domain === undefined) this.settle();
    else this.toggle(domain);
    return true;
  }

  /** The button of the mouse goes down. No click has to follow, for example after a drag, so the timer runs here too. */
  press(): void {
    this.isPressed = true;
    this.wait();
  }

  /** The press became a drag of the lead, so no click follows. */
  drag(): void {
    this.settle();
  }

  /** Changes what the user sees now. */
  toggle(domain: string): void {
    this.choices.set(domain, !this.isOpen(domain));
    this.settle();
  }

  private wait(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.settle(), DOUBLE_CLICK_MS);
  }

  private settle(): void {
    clearTimeout(this.timer);
    this.isPressed = false;
    this.clicked = undefined;
    this.listed = this.page;
    this.redraw();
  }
}
