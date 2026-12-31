import type { Overview } from "../web/api.ts";
import { h } from "./dom.ts";
import { Duty } from "./duty.ts";
import { icon } from "./icons.ts";
import { Rings } from "./rings.ts";
import { Speaker } from "./sound.ts";

/** The states of the button, with the names of their icons. */
const STATES = {
  sound: "Sound is on. It plays when a session needs you, and when a lead is done with its turn.",
  mute: "Sound is off.",
  blocked: "The browser blocks the sound until you click or press a key in this page.",
} as const;

/** Plays a sound when a session waits for the user. The element is the button that switches the sound on and off. */
export class Bell {
  readonly element = h("button", { type: "button", class: "quiet sound", "aria-label": "Sound", onclick: () => this.toggle() });
  private readonly rings = new Rings();
  // Not `crypto.randomUUID`: over HTTP, only localhost has it.
  private readonly duty = new Duty(String(Math.random()));
  private readonly speaker = new Speaker(() => this.refresh(true));
  private readonly dutyChanged: () => void;
  private shown: keyof typeof STATES | undefined;
  private wasOnDuty = false;
  private isLeaving = false;

  /** `dutyChanged` runs when `isOnDuty` changes. */
  constructor(dutyChanged: () => void) {
    this.dutyChanged = dutyChanged;
    addEventListener("focus", () => this.refresh(true));
    document.addEventListener("visibilitychange", () => this.refresh(true));
    // Another tab changed something.
    addEventListener("storage", () => this.refresh());
    // The page can come back from the cache of the browser.
    addEventListener("pageshow", () => {
      this.isLeaving = false;
      this.refresh(true);
    });
    addEventListener("pagehide", () => {
      this.isLeaving = true;
      this.duty.giveBack();
      this.refresh();
    });
    // The button has its own click. Before that, a key on it must not end the blocked state that the click looks at.
    const start = ({ target }: Event) => this.duty.isOn && !this.element.contains(target as Node) && void this.speaker.start();
    for (const type of ["click", "keydown"]) addEventListener(type, start, { capture: true });
    this.refresh();
  }

  /** True if this tab rings for all tabs of the browser. Then it needs the overviews also while it is hidden. */
  get isOnDuty(): boolean {
    return this.duty.isOn && !this.speaker.isBlocked && this.duty.isMine;
  }

  /** Takes each new overview. */
  update(overview: Overview): void {
    const sound = this.rings.next(overview);
    if (sound && this.isOnDuty) void this.speaker.play(sound);
  }

  /** Call it when the page stops the overviews. */
  pause(): void {
    this.rings.forget();
  }

  private toggle(): void {
    // A click on a blocked button wants to hear something.
    this.duty.isOn = !this.duty.isOn || this.speaker.isBlocked;
    if (this.duty.isOn) void this.speaker.play("question");
    else this.speaker.stop();
    this.refresh(true);
  }

  /** `isUsed` is true if the user has just come to this tab. */
  private refresh(isUsed = false): void {
    const { isOn } = this.duty;
    if (isOn) void this.speaker.start();
    if (isOn && !this.speaker.isBlocked && !this.isLeaving) this.duty.take(isUsed && !document.hidden);
    this.show(!isOn ? "mute" : this.speaker.isBlocked ? "blocked" : "sound");
    if (this.wasOnDuty === this.isOnDuty) return;
    this.wasOnDuty = !this.wasOnDuty;
    this.dutyChanged();
  }

  private show(name: keyof typeof STATES): void {
    const problems = [...this.speaker.problems.values()].map((problem) => ` ${problem}.`).join("");
    this.element.title = name === "sound" && problems ? `Sound is on, but a sound file of yours does not play.${problems}` : STATES[name];
    this.element.setAttribute("aria-pressed", String(name !== "mute"));
    // A new icon between the press and the release of the mouse would stop the click.
    if (name === this.shown) return;
    this.shown = name;
    this.element.replaceChildren(icon(name));
  }
}
