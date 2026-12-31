import type { ConfigDraftView, ConfigFileView, ConfigNews, DomainView, SessionView } from "../web/api.ts";
import { splitHidden } from "../web/shared.ts";
import { button, query, run, showNotice } from "./client.ts";
import { h, List } from "./dom.ts";
import { afterApproval, pickFile, sizeOf, type Step, stepsOf, wholeText, whyNotApprove } from "./draft.ts";
import { Notes } from "./notes.ts";
import { ReadingPlace } from "./place.ts";
import { withMore } from "./scroller.ts";
import { count } from "./status.ts";

/** A new version of the draft can come in the moment of a click. This long, the user cannot approve it. */
const PAUSE_MS = 1_000;

/**
 * The draft of the config next to the chat of the lead that writes it. A window without a place for two columns shows only
 * `line`, above the text field of the chat. Both are always there, and the style sheet decides which one shows.
 */
export class DraftPanel {
  readonly element: HTMLElement;
  readonly line = h("div", { class: "todo", hidden: true });
  /** Changes the height of `line`. */
  private readonly resize: (change: () => void) => void;
  private readonly notes: Notes;
  private news: ConfigNews | undefined;
  private domains: DomainView[] = [];
  private draft: ConfigDraftView | undefined;
  /** Why orc cannot read the draft. */
  private failure: string | undefined;
  /** The version in the news that the page has asked for. */
  private asked: string | undefined;
  /** Only the answer to the last request counts. */
  private requests = 0;
  private loading: Promise<void> | undefined;
  /** The time from which on the user can approve the version on the screen, in ms. */
  private readyAt = 0;
  private isBusy = false;
  private openPath: string | undefined;
  private isWhole = false;
  /** What each part of the page shows now. */
  private readonly drawn = new Map<string, string>();

  private readonly status = h("div", { class: "said", role: "status", hidden: true });
  private readonly hint = h("p", { class: "hint" });
  private readonly steps = new List<Step>(h("div", { class: "steps" }), (step) => (step.kind === "web" ? "web" : `${step.domain}/lead`), (step) => this.stepRow(step));
  private readonly stepsPart = h("section", { hidden: true }, h("h2", {}, "Next steps"), this.steps.parent);
  private readonly about = h("div", { class: "about" });
  private readonly files = new List<ConfigFileView & { isOpen: boolean }>(
    h("div", { class: "changed-files" }),
    ({ path }) => path,
    (file) => this.fileRow(file),
  );
  private readonly fileName = h("code");
  private readonly views = [false, true].map((isWhole) => h("button", { type: "button", onclick: () => this.showWhole(isWhole) }, isWhole ? "Full text" : "Diff"));
  private readonly fileBar = h("div", { class: "file-bar" }, this.fileName, h("div", { class: "switch" }, ...this.views));
  private readonly lines = h("div", { class: "diff" });
  private readonly scroll = h("div", { class: "scroll" }, this.lines);
  private readonly place = new ReadingPlace(this.scroll, () => Array.from(this.lines.querySelectorAll<HTMLElement>("p, code"), (element) => ({ element })));
  private readonly reason = h("p", { class: "hint" });
  private readonly approve = h("button", { type: "button", class: "primary approve", onclick: () => void this.approveShown() }, "Approve");
  private readonly reject = button("Reject", () => this.rejectDraft());
  private readonly footer: HTMLElement;

  constructor(id: string, resize: (change: () => void) => void) {
    this.resize = resize;
    this.notes = new Notes(id, { show: hiddenMarked, onSent: () => this.redrawFile() });
    this.footer = h("div", { class: "answer-area review" }, this.reason, this.notes.hint, h("div", { class: "buttons" }, this.notes.send, this.reject, this.approve));
    this.element = h(
      "section",
      { class: "draft", "aria-label": "Changes of the config" },
      withMore(h("div", { class: "head" }, this.status, this.hint, this.stepsPart, this.about, this.files.parent), "More"),
      this.fileBar,
      this.scroll,
      this.footer,
    );
    this.show();
  }

  /** Runs a change of the width. The first visible line of the diff stays at its place. */
  changeWidth(change: () => void): void {
    this.place.keep(change);
  }

  update(domains: DomainView[], session: SessionView | undefined): void {
    this.domains = domains;
    if (session) this.notes.update(session);
    this.show();
  }

  /** The news come only after a change. The draft itself is another request, because orc needs git for it. */
  receive(news: ConfigNews): void {
    this.news = news;
    if (news.draft === undefined) this.dropDraft();
    else if (news.draft !== this.asked) void this.load();
    this.show();
  }

  /** Reads the draft. It ends when the page has the answer to the last request, also if that is not this one. */
  private async load(): Promise<void> {
    const loading = (this.loading = this.request());
    await loading;
    if (this.loading !== loading) await this.loading;
  }

  private async request(): Promise<void> {
    const request = ++this.requests;
    this.asked = this.news?.draft;
    try {
      const draft = await query<ConfigDraftView | null>("config");
      if (request === this.requests) this.setDraft(draft ?? undefined);
    } catch (error) {
      if (request !== this.requests) return;
      this.dropDraft();
      this.failure = (error as Error).message;
    }
    this.show();
  }

  /** The next news with a draft lead to a request, and an answer that is still on its way does not count. */
  private dropDraft(): void {
    this.requests++;
    this.asked = undefined;
    this.setDraft(undefined);
  }

  private setDraft(draft: ConfigDraftView | undefined): void {
    this.failure = undefined;
    if (draft && draft.id !== this.draft?.id) {
      // What the page said is about the draft before this one.
      this.say([]);
      this.readyAt = Date.now() + PAUSE_MS;
      setTimeout(() => this.show(), PAUSE_MS);
    }
    this.draft = draft;
  }

  /** Returns true if this part does not show the value yet. Another redraw could take a selection or the focus from the user. */
  private isNew(part: string, value: unknown): boolean {
    const json = JSON.stringify(value) ?? "";
    if (this.drawn.get(part) === json) return false;
    this.drawn.set(part, json);
    return true;
  }

  private show(): void {
    const { draft, failure, news } = this;
    const steps = news ? stepsOf(news, this.domains) : [];
    const isEmpty = draft === undefined && failure === undefined;
    this.hint.hidden = !isEmpty || steps.length > 0 || !this.status.hidden;
    // Before the first news, nobody knows if there is a draft.
    this.hint.textContent = news ? "The changes of the config that wait for your approval show here." : "";
    this.stepsPart.hidden = steps.length === 0;
    this.steps.update(steps);
    const next = draft?.effects && afterApproval(draft.effects, this.domains);
    if (this.isNew("about", [draft, failure, next])) this.about.replaceChildren(...this.aboutDraft(next));
    const open = draft && pickFile(draft.files, this.openPath);
    this.openPath = open?.path ?? this.openPath;
    this.files.update((draft?.files ?? []).map((file) => ({ ...file, isOpen: file === open })));
    this.drawFile();
    this.footer.hidden = isEmpty;
    this.notes.hint.hidden = open === undefined;
    const reason = failure !== undefined ? "orc cannot read the draft" : draft && whyNotApprove(draft);
    this.reason.hidden = reason === undefined;
    this.reason.textContent = `You cannot approve this: ${reason}.`;
    this.approve.disabled = this.isBusy || draft === undefined || reason !== undefined || Date.now() < this.readyAt;
    this.showLine(steps, reason);
  }

  /** The message of the lead, and what orc says about the draft. */
  private aboutDraft(next: string | undefined): (Node | string)[] {
    const { draft, failure } = this;
    if (failure !== undefined) return [this.problemPart("orc cannot read the draft:", [failure])];
    if (!draft) return [];
    const { message, files, problems, conflicts } = draft;
    const canApprove = whyNotApprove(draft) === undefined;
    // The news do not tell of a repo that somebody has created since then.
    const again = h("div", {}, button("Check again", () => this.load()));
    return [
      h("p", { class: "message" }, ...(message === "" ? ["The leader has not written yet what changes and why."] : hiddenMarked(message))),
      ...(problems.length > 0 ? [this.problemPart(`${count(problems.length, "problem")}. The leader has to correct the draft:`, problems), again] : []),
      ...(conflicts.length > 0
        ? [this.problemPart("Somebody else has changed these live files since the start of the draft. The leader has to start a new draft from them:", conflicts)]
        : []),
      ...(files.length === 0 ? [h("p", { class: "hint" }, "The draft has no change yet.")] : []),
      ...(canApprove && next !== undefined ? [h("p", { class: "hint" }, next)] : []),
    ];
  }

  private problemPart(title: string, problems: string[]): HTMLElement {
    return h("div", { class: "problems" }, h("p", {}, title), h("ul", {}, ...problems.map((problem) => h("li", {}, ...hiddenMarked(problem)))));
  }

  private fileRow(file: ConfigFileView & { isOpen: boolean }): HTMLElement {
    const open = () => {
      this.openPath = file.path;
      this.show();
    };
    return h("button", { type: "button", "aria-pressed": String(file.isOpen), onclick: open }, h("code", {}, ...hiddenMarked(file.path)), h("small", {}, sizeOf(file)));
  }

  private showWhole(isWhole: boolean): void {
    this.isWhole = isWhole;
    this.show();
  }

  /** Draws the open file. Without a change it does nothing, because the user can be reading or writing there. */
  private drawFile(): void {
    const file = this.draft && pickFile(this.draft.files, this.openPath);
    this.fileBar.hidden = this.scroll.hidden = file === undefined;
    const isWhole = this.isWhole && file?.text !== undefined;
    if (!this.isNew("file", [isWhole, file])) return;
    if (!file) return this.lines.replaceChildren();
    const { path, status, text, hunks } = file;
    this.fileName.replaceChildren(...hiddenMarked(path));
    for (const [i, view] of this.views.entries()) {
      view.setAttribute("aria-pressed", String(isWhole === (i === 1)));
      view.disabled = i === 1 && text === undefined;
      view.title = view.disabled ? "The draft removes this file" : "";
    }
    const top = this.lines.dataset.path === path ? this.scroll.scrollTop : 0;
    this.notes.redraw(() => {
      const parts = (isWhole ? [wholeText(text ?? "")] : hunks).filter(({ lines }) => lines.length > 0).map((hunk) => this.notes.hunk(path, hunk));
      const empty = parts.length === 0 ? h("p", { class: "hint" }, status === "deleted" ? "The file was empty." : "The file is empty.") : undefined;
      const others = this.notes.others("Your notes on lines that are not in this view:");
      this.lines.replaceChildren(...[others, empty, ...parts].filter((part) => part !== undefined));
    });
    this.lines.dataset.path = path;
    this.scroll.scrollTop = top;
  }

  /** The notes are not a part of the file. */
  private redrawFile(): void {
    this.drawn.delete("file");
    this.drawFile();
  }

  /** Approves the version on the screen, and no other one. */
  private async approveShown(): Promise<void> {
    const { draft } = this;
    const notes = this.notes.ready.length;
    if (!draft || (notes > 0 && !confirm(`Approve without your ${count(notes, "note")}? The leader does not get ${notes === 1 ? "it" : "them"}.`))) return;
    await this.approveVersion(draft.id);
  }

  private async approveVersion(id: string): Promise<void> {
    this.isBusy = true;
    this.show();
    try {
      const output = await run("config", { action: "approve", id });
      this.notes.clear();
      this.dropDraft();
      this.say(output.filter((line, i) => i === 0 || line.startsWith("warning:")));
    } catch (error) {
      await this.load();
      const isOther = this.draft !== undefined && this.draft.id !== id;
      this.say([isOther ? "The draft has changed since you looked at it, so orc did not approve it. This is the new version." : (error as Error).message], true);
    }
    this.isBusy = false;
    this.show();
  }

  private async rejectDraft(): Promise<void> {
    const notes = this.notes.ready.length;
    if (!confirm(`Reject this draft?${notes > 0 ? ` The leader does not get your ${count(notes, "note")}.` : ""} You can bring the draft back with a command, which the page shows then.`)) return;
    try {
      const output = await run("config", { action: "reject" });
      this.notes.clear();
      this.dropDraft();
      this.say(output);
    } catch (error) {
      this.say([(error as Error).message], true);
    }
    this.show();
  }

  /** Shows a text until the next version of the draft. It can be an output of orc with a command, so nothing hides it. */
  private say(lines: string[], isError = false): void {
    this.status.hidden = lines.length === 0;
    this.status.classList.toggle("failed", isError);
    this.status.replaceChildren(...lines.map((line) => h("p", {}, ...hiddenMarked(line.trim()))));
    // Without the column, only a notice can say it.
    if (this.element.offsetParent === null && this.element.isConnected) showNotice(lines.join("\n"), isError);
  }

  private stepRow(step: Step): HTMLElement {
    if (step.kind === "web") return h("div", {}, h("p", {}, "orc web needs a restart. Run this in a terminal:"), h("pre", { tabIndex: 0 }, step.command));
    const { domain, label, text, off } = step;
    const link = h("a", { href: `#/s/${domain}/lead` }, label);
    return h("div", {}, h("p", {}, link, ` ${text}.`, off !== undefined && h("small", {}, ` It ${off}.`)), this.stepButton(step));
  }

  private stepButton({ domain, action, off }: Step & { kind: "lead" }): HTMLButtonElement {
    const element = button(action === "restart" ? "Restart" : "Start", async () => {
      try {
        const output = await run("lead", { action, domain });
        this.say(output.filter((line, i) => i === 0 || line.startsWith("warning:")));
      } catch (error) {
        this.say([(error as Error).message], true);
      }
    });
    element.disabled = off !== undefined;
    return element;
  }

  /** One line for the phone: the draft, or the first step. */
  private showLine(steps: Step[], reason: string | undefined): void {
    const { draft, failure } = this;
    const files = draft?.files.length ?? 0;
    const [step] = steps;
    if (!this.isNew("line", [draft?.id, failure, reason, files, steps, this.isBusy])) return;
    let parts: (Node | string)[] = [];
    if (failure !== undefined || (draft && (files > 0 || draft.problems.length > 0))) {
      const approve = h("button", { type: "button", class: "primary", disabled: reason !== undefined || this.isBusy, onclick: () => draft && this.askApproval(draft) }, "Approve");
      parts = [h("p", {}, `${count(files, "file")} changed`, reason !== undefined && h("small", {}, `, but ${reason}`)), approve];
      if (failure !== undefined) parts = [h("p", {}, "orc cannot read the draft of the leader.")];
    } else if (step) {
      const more = steps.length > 1 ? ` (1 of ${steps.length})` : "";
      if (step.kind === "web") parts = [h("p", {}, "orc web needs a restart: ", h("code", {}, step.command))];
      else parts = [h("p", {}, `${step.label} ${step.text}${more}.`, step.off !== undefined && h("small", {}, ` It ${step.off}.`)), this.stepButton(step)];
    }
    if (parts.length === 0 && this.line.hidden) return;
    this.resize(() => {
      this.line.hidden = parts.length === 0;
      this.line.replaceChildren(...parts);
    });
  }

  /** There is no diff on a phone except the text of the lead. So the question has what orc itself knows about the draft. */
  private askApproval(draft: ConfigDraftView): void {
    const cancel = h("button", { type: "button", autofocus: true }, "Cancel");
    const files = draft.files.map((file) => h("li", {}, h("code", {}, ...hiddenMarked(file.path)), h("small", {}, sizeOf(file))));
    const form = h(
      "form",
      {},
      h("h2", {}, "Approve this change of the config?"),
      h("p", {}, ...hiddenMarked(draft.message)),
      h("ul", { class: "sizes" }, ...files),
      h("div", { class: "buttons" }, cancel, h("button", { class: "primary" }, "Approve")),
    );
    const dialog = h("dialog", {}, form);
    dialog.onclose = () => dialog.remove();
    cancel.onclick = () => dialog.close();
    form.onsubmit = (event) => {
      event.preventDefault();
      dialog.close();
      void this.approveVersion(draft.id);
    };
    document.body.append(dialog);
    dialog.showModal();
  }
}

/** The user must see all that they approve, also a character that shows nothing. */
function hiddenMarked(text: string): (Node | string)[] {
  return splitHidden(text).map(({ text, isHidden }) => (isHidden ? h("mark", { title: "A hidden character" }, text) : text));
}
