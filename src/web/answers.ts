import { setTimeout as sleep } from "node:timers/promises";
import { type Dialog, parseDialog } from "../dialog.ts";

/** Claude Code needs up to 90 ms to replace a dialog after its answer. */
const ANSWER_MS = 150;
const POLL_MS = 10;
/** These keys move the cursor, toggle an option or edit a text. They never close a dialog. */
const STAYS = /^(\x1b[[O][A-D]|[ \x7f])+$/;

/**
 * Finds out if a key belongs to a dialog of Claude Code. The screen decides, because the state is late: after
 * the answer to a permission prompt, no hook runs until the tool ends.
 */
export class Answers {
  private readonly readScreen: () => Promise<string>;
  /** The dialog that got the last key that can be an answer. */
  private answered = { dialog: "", until: 0 };

  constructor(readScreen: () => Promise<string>) {
    this.readScreen = readScreen;
  }

  async has(input: string): Promise<boolean> {
    let dialog = await this.read();
    // A fast key after an answer can find the old dialog on the screen. It would then look like a part of the answer.
    while (dialog !== undefined && dialog === this.answered.dialog && Date.now() < this.answered.until) {
      await sleep(POLL_MS);
      dialog = await this.read();
    }
    if (dialog === undefined) return false;
    this.answered = { dialog, until: STAYS.test(input) ? 0 : Date.now() + ANSWER_MS };
    return true;
  }

  private async read(): Promise<string | undefined> {
    const dialog = parseDialog(await this.readScreen());
    return dialog && idWithCursor(dialog);
  }
}

function idWithCursor({ id, cursor }: Dialog): string {
  return `${id} ${cursor}`;
}
