import { arrange } from "../web/shared.ts";

/** After this time, the order of the server counts again. It has sent the new one long before, if no other device has changed it. */
export const SETTLE_MS = 3_000;

/**
 * Shows a new order of the leads at once, while the server saves it. It has no DOM, so that a test can run it.
 *
 * An overview from before the save can still come after it. So the choice of the user wins until the server sends the same order.
 */
export class LeadOrder {
  private readonly save: (names: string[]) => Promise<boolean>;
  private readonly redraw: () => void;
  /** What the user chose, until the server has it. */
  private chosen: string[] | undefined;
  private isSaving = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** `save` returns false if the server does not have the order. `redraw` runs when the list can look different. */
  constructor(save: (names: string[]) => Promise<boolean>, redraw: () => void) {
    this.save = save;
    this.redraw = redraw;
  }

  /** Takes the domains in the order of the server. */
  apply<T extends { name: string }>(domains: T[]): T[] {
    if (!this.chosen) return domains;
    const arranged = arrange(domains, this.chosen);
    if (!this.isSaving && arranged.every((domain, i) => domain === domains[i])) this.drop();
    return arranged;
  }

  choose(names: string[]): void {
    this.drop();
    this.chosen = names;
    this.redraw();
    if (!this.isSaving) void this.saveAll();
  }

  /** One request at a time, so that the last order also arrives last. Without this, two quick moves could end with the first one. */
  private async saveAll(): Promise<void> {
    this.isSaving = true;
    let saved: string[] | undefined;
    let isSaved = false;
    while (this.chosen && this.chosen !== saved) {
      saved = this.chosen;
      isSaved = await this.save(saved);
    }
    this.isSaving = false;
    if (isSaved) this.timer = setTimeout(() => this.forget(), SETTLE_MS);
    else this.drop();
    this.redraw();
  }

  private drop(): void {
    clearTimeout(this.timer);
    this.chosen = undefined;
  }

  private forget(): void {
    this.drop();
    this.redraw();
  }
}
