/**
 * What the chat says while Claude works. The words say nothing about the work, so none of them can be false or alarm
 * somebody: no "Testing", "Deleting" or "Finishing".
 */
export const WORDS: readonly string[] = [
  ...["Ambling", "Basking", "Beachcombing", "Birdwatching", "Bubbling", "Buzzing", "Crocheting", "Foraging", "Gardening", "Gliding"],
  ...["Humming", "Juggling", "Kayaking", "Knitting", "Paddling", "Pottering", "Purring", "Sailing", "Skating", "Stargazing"],
  ...["Strolling", "Strumming", "Tiptoeing", "Toasting", "Tootling", "Twinkling", "Twirling", "Waltzing", "Whistling", "Whittling"],
];

export const WORD_MS = 10_000;

/** Returns a word by chance, but never `last`. */
export function nextWord(last?: string, random = Math.random): string {
  const words = WORDS.filter((word) => word !== last);
  return words[Math.floor(random() * words.length)]!;
}

/** Chooses a word at the start of a turn, and another one every 10 seconds. */
export class RunningWord {
  /** Undefined while Claude does not work. */
  private readonly show: (word: string | undefined) => void;
  private last: string | undefined;
  private isWorking = false;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(show: (word: string | undefined) => void) {
    this.show = show;
  }

  /** The page calls this for each status, so the same values change nothing. Without `canChange`, the word stays the same. */
  update(isWorking: boolean, canChange: boolean): void {
    if (isWorking !== this.isWorking) {
      this.isWorking = isWorking;
      if (isWorking) this.change();
      else this.show(undefined);
    }
    const needsTimer = isWorking && canChange;
    if (needsTimer) this.timer ??= setInterval(() => this.change(), WORD_MS);
    else {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private change(): void {
    this.last = nextWord(this.last);
    this.show(this.last);
  }
}
