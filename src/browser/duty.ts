const SWITCH = "sound";
const TAB = "sound:tab";

/**
 * What the tabs of a browser share about the sound, in `localStorage`. Only one tab rings: the one that the user
 * used last. A tab that closes gives the duty back, and the next tab takes it. There is no timer, because the
 * browser slows the timers of a hidden tab.
 */
export class Duty {
  private readonly tab: string;

  /** `tab` is a name that no other tab has. */
  constructor(tab: string) {
    this.tab = tab;
  }

  get isOn(): boolean {
    return localStorage.getItem(SWITCH) !== "off";
  }

  set isOn(isOn: boolean) {
    localStorage.setItem(SWITCH, isOn ? "on" : "off");
  }

  /** True if this tab has to ring. */
  get isMine(): boolean {
    return localStorage.getItem(TAB) === this.tab;
  }

  /** Only for a tab that can play a sound. Without `isUsed`, it takes the duty only if no other tab has it. */
  take(isUsed: boolean): void {
    // If two tabs take it at the same time, the last one keeps it, because both read the same value later.
    if (isUsed || localStorage.getItem(TAB) === null) localStorage.setItem(TAB, this.tab);
  }

  giveBack(): void {
    if (this.isMine) localStorage.removeItem(TAB);
  }
}
