import { button, run, showNotice, showOutput } from "./client.ts";
import { h } from "./dom.ts";
import { icon } from "./icons.ts";
import { chatActionOf } from "./keys.ts";

/**
 * The text field for an own answer to a question. It lives as long as its question, and not as long as its element in
 * the page: the question draws again if for example the size of the window changes, and the text must stay.
 */
export class AnswerField {
  readonly element: HTMLFormElement;
  /** The same for all versions of the question on the screen. */
  readonly topic: string;
  /** Opens the field. */
  readonly opener: HTMLButtonElement;
  isOpen = false;
  /** Shows the options, or the field in their place. */
  onToggle: () => void = () => {};
  private readonly text: HTMLTextAreaElement;
  private readonly send = h("button", { class: "primary round", "aria-label": "Send", title: "Send (Enter)" }, icon("up"));
  private readonly back: HTMLButtonElement;
  /** A notice would lie on the button "Send". */
  private readonly error = h("p", { class: "failed", role: "alert", hidden: true });
  private readonly keep: (text: string) => void;
  private dialog = "";
  private choice = "";
  private isSending = false;
  private isGone = false;

  /** `keep` gets the text if the question goes away before the user has sent it. */
  constructor(session: string, topic: string, label: string, keep: (text: string) => void) {
    [this.topic, this.keep] = [topic, keep];
    const text = (this.text = h("textarea", { rows: 2, placeholder: label, "aria-label": label }));
    this.opener = button(label, () => this.toggle(true));
    this.back = button("Back", () => this.toggle(false), { class: "quiet" });
    this.element = h("form", { class: "composer" }, text, this.error, h("div", {}, this.back, h("small"), this.send));
    text.onkeydown = (event) => {
      const action = chatActionOf(event, matchMedia("(hover: none)").matches);
      if (action === undefined) return;
      event.preventDefault();
      if (action === "send") this.element.requestSubmit();
    };
    this.element.onsubmit = async (event) => {
      event.preventDefault();
      if (this.isSending || text.value.trim() === "") return;
      this.lock(true);
      try {
        showOutput(await run("approve", { session, choice: this.choice, dialog: this.dialog, text: text.value }), true);
        [text.value, this.isOpen] = ["", false];
      } catch (error) {
        this.fail((error as Error).message);
      }
      this.lock(false);
      this.onToggle();
    };
  }

  /** The field answers this version of the question. */
  connect(dialog: string, choice: string): void {
    [this.dialog, this.choice] = [dialog, choice];
    // The browser drops the focus when the element moves to a new place.
    if (document.activeElement === this.text) queueMicrotask(() => this.text.focus({ preventScroll: true }));
  }

  /** The question is not there any more. A text that the user has put away with "Back" goes away too. */
  end(): void {
    this.isGone = true;
    if (!this.isSending) this.giveBack();
  }

  private fail(message: string): void {
    [this.error.textContent, this.error.hidden] = [`Not sent: ${message}`, false];
    if (!this.isGone) return;
    showNotice(message, true);
    this.giveBack();
  }

  private giveBack(): void {
    if (this.isOpen && this.text.value.trim() !== "") this.keep(this.text.value);
    this.text.value = "";
  }

  private toggle(isOpen: boolean): void {
    this.isOpen = isOpen;
    this.onToggle();
    if (isOpen) this.text.focus();
    else this.opener.focus();
  }

  private lock(isSending: boolean): void {
    this.isSending = isSending;
    if (isSending) this.error.hidden = true;
    this.text.readOnly = isSending;
    this.send.disabled = this.back.disabled = isSending;
  }
}
