import type { DomainView, HandoffView } from "../web/api.ts";
import { button, query, run, showOutput } from "./client.ts";
import { age, h } from "./dom.ts";
import { domainLabel, domainLabelWithId, leadOf } from "./status.ts";

/** A handoff that the user has changed, by domain. It is only in the page, the same as an unsent prompt. */
const edits = new Map<string, { text: string; written: string }>();

/** The dialog that replaces a lead by one with a new conversation. While it is open, it follows the work of the lead. */
export class ReplaceLeader {
  private readonly domain: string;
  /** The name for a question, with the id. */
  private label = "";
  private readonly title = h("h2");
  private readonly dialog: HTMLDialogElement;
  private readonly info = h("p");
  private readonly text = h("textarea", { rows: 12, required: true });
  private readonly changed = h("small");
  private readonly field = h("label", {}, "Handoff", this.text, this.changed);
  private readonly error = h("p", { class: "failed", role: "alert", hidden: true });
  private readonly conflict: HTMLElement;
  private readonly ask = button("", () => this.requestHandoff());
  private readonly startWithout = button("Start without a handoff", () => this.confirmStart());
  private readonly start = h("button", { class: "primary" }, "Replace leader");
  private runs = false;
  /** The version of the text in the field. */
  private written = "";
  /** What the dialog shows now, as far as the overview knows it. */
  private shown = "";

  constructor(domain: DomainView, onClose: () => void) {
    this.domain = domain.name;
    this.conflict = h(
      "div",
      { class: "conflict" },
      h("p", {}, "The handoff has a newer version. Your text is not saved."),
      button("Drop my text and show the new version", () => {
        edits.delete(this.domain);
        return this.load();
      }),
    );
    // Not the text gets the focus: on a phone, the keyboard would cover it before the user has read it.
    const cancel = h("button", { type: "button", autofocus: true, onclick: () => this.dialog.close() }, "Cancel");
    const buttons = h("div", { class: "buttons" }, cancel, this.ask, this.startWithout, this.start);
    const form = h("form", {}, this.title, this.info, this.field, this.conflict, this.error, buttons);
    this.dialog = h("dialog", {}, form);
    this.text.oninput = () => edits.set(this.domain, { text: this.text.value, written: this.written });
    form.onsubmit = async (event) => {
      event.preventDefault();
      this.start.disabled = true;
      await this.startLead({ text: this.text.value, written: this.written });
      this.start.disabled = false;
    };
    this.dialog.onclose = () => {
      this.dialog.remove();
      onClose();
    };
    void this.open(domain);
  }

  /** Shows the dialog when it knows its content, so that it does not change its size at once. */
  private async open(domain: DomainView): Promise<void> {
    await this.update(domain);
    document.body.append(this.dialog);
    this.dialog.showModal();
  }

  close(): void {
    this.dialog.close();
  }

  async update(domain: DomainView): Promise<void> {
    this.label = domainLabelWithId(domain);
    this.title.textContent = `Replace the leader of ${domainLabel(domain)}`;
    this.runs = leadOf(domain).status !== "exited";
    const next = JSON.stringify([this.runs, domain.handoff]);
    if (next === this.shown) return;
    this.shown = next;
    await this.load();
  }

  /** Reads the handoff from the server. The overview has only the time of its last change. */
  private async load(): Promise<void> {
    try {
      this.show(await query<HandoffView>("handoff", { domain: this.domain }));
    } catch (error) {
      this.fail(error);
    }
  }

  private show({ text, written = "", asked }: HandoffView): void {
    const isReady = text !== undefined;
    let isOld = false;
    if (isReady) {
      const edit = edits.get(this.domain);
      // A start that failed after the check has saved the text of the user. Then this is no change of somebody else.
      if (edit?.text.trimEnd() === text.trimEnd()) edits.delete(this.domain);
      const present = edits.get(this.domain) ?? { text, written };
      isOld = present.written !== written;
      this.written = present.written;
      // An equal text stays as it is, because a new value moves the cursor.
      if (this.text.value !== present.text) this.text.value = present.text;
      this.changed.replaceChildren("Last change ", age(present.written), " ago");
    }
    this.info.replaceChildren(...this.describe(isReady, asked));
    this.field.hidden = !isReady;
    this.text.disabled = !isReady;
    this.conflict.hidden = !isOld;
    // The line about the newer version says what to do now, so an older refusal does not matter any more.
    if (isOld) this.error.hidden = true;
    this.ask.hidden = !this.runs;
    this.ask.textContent = isReady || asked !== undefined ? "Ask again" : "Ask for a handoff";
    this.ask.className = isReady || asked !== undefined ? "" : "primary";
    this.startWithout.hidden = isReady;
    // The server would refuse the text for an old version.
    this.start.hidden = !isReady || isOld;
  }

  private describe(isReady: boolean, asked: string | undefined): (string | Node)[] {
    if (isReady) return ["The new lead starts with an empty conversation. It gets the memory and this text, which you can edit."];
    if (!this.runs) return ["The lead does not run, so it cannot write a handoff. A new lead starts with an empty conversation and the memory."];
    if (asked !== undefined) {
      return ["You asked for the handoff ", age(asked), " ago, and the lead has not written it yet. You can close this window: the page of the lead shows when it is ready."];
    }
    return ["A new lead starts with an empty conversation and the memory. A handoff also tells it about the work in progress: the present lead writes it, and you can edit it."];
  }

  private async requestHandoff(): Promise<void> {
    if (edits.has(this.domain) && !confirm("Ask for a new handoff? Your changes in this text are lost.")) return;
    this.error.hidden = true;
    try {
      showOutput(await run("lead", { action: "handoff", domain: this.domain }), true);
      edits.delete(this.domain);
    } catch (error) {
      this.fail(error);
    }
    await this.load();
  }

  private async confirmStart(): Promise<void> {
    if (confirm(`Start a new lead for ${this.label} without a handoff? It then knows nothing about the work in progress.`)) {
      await this.startLead({ handoff: "none" });
    }
  }

  private async startLead(input: Record<string, string>): Promise<void> {
    this.error.hidden = true;
    try {
      const output = await run("lead", { action: "new", domain: this.domain, ...input });
      edits.delete(this.domain);
      this.dialog.close();
      showOutput(output);
      location.hash = `#/s/${this.domain}/lead/chat`;
    } catch (error) {
      this.fail(error);
      await this.load();
    }
  }

  /** A notice would be behind the dialog. */
  private fail(error: unknown): void {
    this.error.textContent = (error as Error).message;
    this.error.hidden = false;
  }
}
