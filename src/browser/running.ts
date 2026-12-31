import { h } from "./dom.ts";
import { RunningWord } from "./words.ts";

/**
 * The line above the text field that says that Claude works, with the button that stops it. It keeps its height and the
 * place of the button while it is empty, so nothing moves.
 */
export class RunningLine {
  readonly element: HTMLElement;
  /** The header has the status for a screen reader, which would read each new word here. */
  private readonly words = h("span", { "aria-hidden": "true" });
  private readonly stop: HTMLButtonElement;
  private readonly word = new RunningWord((word) => this.show(word));
  private readonly calm = matchMedia("(prefers-reduced-motion: reduce)");
  private readonly closed = new AbortController();
  private isWorking = false;
  private isStopping = false;
  private present: string | undefined;

  constructor(onStop: () => void) {
    this.stop = h("button", { type: "button", title: "Stop Claude (Esc)", disabled: true, onclick: onStop }, "Stop");
    // The focus stays in the text field. On a phone, its keyboard stays open.
    this.stop.onmousedown = (event) => event.preventDefault();
    this.element = h("div", { class: "turn-word" }, this.words, this.stop);
    const { signal } = this.closed;
    const refresh = () => this.update(this.isWorking);
    document.addEventListener("visibilitychange", refresh, { signal });
    this.calm.addEventListener("change", refresh, { signal });
  }

  update(isWorking: boolean): void {
    this.isWorking = isWorking;
    this.word.update(isWorking, !document.hidden && !this.calm.matches);
  }

  /** `isPossible` is true if the button stops something. */
  showStop({ isPossible, isStopping }: { isPossible: boolean; isStopping: boolean }): void {
    this.stop.disabled = !isPossible;
    this.isStopping = isStopping;
    this.show(this.present);
  }

  close(): void {
    this.closed.abort();
    this.update(false);
  }

  private show(present: string | undefined): void {
    this.present = present;
    const text = present && this.isStopping ? "Stopping" : present;
    if (text === undefined) this.words.replaceChildren();
    // The dots stay, so a new word does not start their movement again.
    else if (this.words.firstChild) this.words.firstChild.textContent = text;
    else this.words.append(h("span", {}, text), ...[1, 2, 3].map(() => h("i", {}, ".")));
  }
}
