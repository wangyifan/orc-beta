/** The page hears of the end of the turn about this long after the answer of the server. */
export const SETTLE_MS = 500;

/**
 * Stops the turn of the open session, for Escape and for the button. It has no DOM, so that a test can run it.
 */
export class TurnStop {
  /** Runs the action on the server. Returns false after an error. */
  private readonly send: () => Promise<boolean>;
  /** Runs after a change of `isStopping`. */
  private readonly onChange: () => void;
  private runs = false;
  private isPending = false;
  /** True from the press until the page hears of the end of the turn. */
  isStopping = false;

  constructor(send: () => Promise<boolean>, onChange: () => void) {
    [this.send, this.onChange] = [send, onChange];
  }

  /** True if a press stops something. */
  get isPossible(): boolean {
    return this.runs && !this.isPending && !this.isStopping;
  }

  /** Takes each status of the session. */
  update(runs: boolean): void {
    this.runs = runs;
    if (!runs) this.show(false);
  }

  async press(): Promise<void> {
    if (!this.isPossible) return;
    this.isPending = true;
    this.show(true);
    const isSent = await this.send();
    this.isPending = false;
    // If a message that waited has started a new turn, or only a subagent runs, the status stays "working".
    if (isSent && this.isStopping) await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    this.show(false);
  }

  private show(isStopping: boolean): void {
    if (this.isStopping === isStopping) return;
    this.isStopping = isStopping;
    this.onChange();
  }
}
