import type { ChatFile, ChatRow, ChatUpdate, DomainView, SessionView } from "../web/api.ts";
import { CONFIG_LEAD } from "../web/shared.ts";
import { type Attachment, Attachments, chatFile, pastedFiles } from "./attachments.ts";
import { act, button, showNotice } from "./client.ts";
import { dialogPanel, endOldField, type Question } from "./dialog.ts";
import { h, List } from "./dom.ts";
import { ABOUT, type Example, EXAMPLES, isFirstMessage, withExample } from "./first.ts";
import { icon } from "./icons.ts";
import { imageLink } from "./image-popup.ts";
import { chatActionOf, isStopKey } from "./keys.ts";
import { markdown } from "./markdown.ts";
import { Minimap } from "./minimap.ts";
import { MinimapButton } from "./minimap-button.ts";
import { ReadingPlace } from "./place.ts";
import { RunningLine } from "./running.ts";
import { LATE_MS, type SentPrompt, SentPrompts, SETTLE_MS } from "./sent.ts";
import type { Tab } from "./session.ts";
import { domainLabel, isFree, isWorking, needsUser } from "./status.ts";
import { TurnStop } from "./stop.ts";
import { waitingTool } from "./waiting.ts";

const SENDERS = { user: "You", lead: "Lead", orc: "orc" };
/** A row of the chat. `waits` is true for a tool call that needs an answer of the user. `note` is for a prompt that is not in the transcript yet. */
type ShownRow = ChatRow & { waits?: boolean; note?: string; isLate?: boolean };

/** The page follows the end of the chat if the user is this close to it. */
const NEAR_END_PX = 80;
/** A timer can be some ms early. */
const TIMER_MS = 50;

/**
 * The text field of each session with its unsent text and files. They are only in the page, so they survive a change
 * of the view, but not a reload. A second field for a session could send a prompt twice while the first one uploads.
 */
const composers = new Map<string, Composer>();

export class ChatTab implements Tab {
  readonly element: HTMLElement;
  private readonly scroll: HTMLElement;
  private readonly earlier: HTMLButtonElement;
  private readonly list: List<ShownRow>;
  private readonly minimap: Minimap;
  private readonly place: ReadingPlace;
  private readonly minimapButton = new MinimapButton((isOn) => this.changeWidth(() => this.minimap.switch(isOn)));
  /** For the header of the page. */
  readonly control = this.minimapButton.element;
  private readonly rows = new Map<number, ChatRow>();
  /** The session, as long as it waits for the user. */
  private asking: SessionView | undefined;
  /** The row of the tool call that waits for the user. */
  private waiting: ShownRow | undefined;
  /** Another question is another item. Otherwise the list would move the focus from one "Yes" to the next, and Enter would approve it. */
  private readonly question = new List<Question>(
    h("div", { class: "questions" }),
    ({ id, dialog }) => `${id} ${dialog?.id}`,
    (question) => dialogPanel(question, (text) => this.composer.keep(text)),
  );
  private readonly stop: TurnStop;
  private readonly running = new RunningLine(() => void this.stop.press());
  private readonly closed = new AbortController();
  private readonly composer: Composer;
  /** Asks the server for all rows and for the status again. */
  private readonly reconnect: () => void;
  /** Undefined before the first status. */
  private isFree: boolean | undefined;
  /** The time when the page saw the end of a turn, in ms. */
  private freeSince = 0;
  /** True if the rows are from the server. The first status after a change of the view is an old one. */
  private hasRows = false;
  /** Takes the place of the text field if Claude does not run. */
  private readonly note = h("p", { class: "hint" });
  private readonly start: HTMLButtonElement;
  /** For a new user. Only the chat of the lead that sets up all others has it. */
  private readonly first: HTMLElement | undefined;
  private isOpen = true;

  /** `above` stands above the text field, except while Claude asks a question. */
  constructor(id: string, loadAll: () => void, reconnect: () => void, above?: HTMLElement) {
    this.reconnect = reconnect;
    this.stop = new TurnStop(() => act("interrupt", { session: id }, true), () => this.running.showStop(this.stop));
    addEventListener("keydown", (event) => this.key(event), { signal: this.closed.signal });
    this.earlier = button("Show earlier messages", loadAll, { class: "earlier", hidden: true });
    const rows = h("div", { class: "chat" });
    this.composer = composers.get(id) ?? new Composer(id);
    composers.set(id, this.composer);
    if (id === CONFIG_LEAD) this.first = firstHint((example) => this.composer.takeExample(example));
    this.scroll = h("div", { class: "scroll" }, this.earlier, rows, this.first);
    const [domain = "", name] = id.split("/");
    this.start =
      name === "lead"
        ? button("Start lead", () => act("lead", { action: "start", domain }, true), { class: "primary" })
        : button("Resume", () => act("resume", { session: id }, true), { class: "primary" });
    const footer = h(
      "div",
      { class: "answer-area" },
      above,
      this.running.element,
      this.question.parent,
      this.composer.element,
      h("div", { class: "gone" }, this.note, this.start),
    );
    this.element = h("div", { class: "tab talk" }, this.scroll, footer);
    this.acceptDrops();
    this.list = new List(rows, ({ id }) => String(id), rowElement);
    const { isOn } = this.minimapButton;
    this.minimap = new Minimap(this.scroll, rows, () => this.list.entries, { isOn, onPlace: (hasPlace) => (this.control.hidden = !hasPlace) });
    this.place = new ReadingPlace(this.scroll, () => this.list.entries);
    this.composer.onChange = (isNew) => {
      const followsEnd = isNew || this.isNearEnd();
      this.showRows();
      if (followsEnd) this.scrollToEnd();
      this.checkLost();
    };
    // A prompt can still be on its way after a change of the tab.
    this.showRows();
  }

  update(session: SessionView, domain: DomainView): void {
    // A worker keeps its id here, also with a name from /rename.
    this.composer.address(session.name === "lead" ? domainLabel(domain) : session.id);
    const followsEnd = this.isNearEnd();
    const { id, role, status, reason, dialog, changed } = session;
    const asks = needsUser(session);
    const isGone = status === "queued" || status === "exited";
    endOldField(id, asks, dialog);
    this.question.update(asks ? [{ id, reason, dialog, changed }] : []);
    this.asking = asks ? session : undefined;
    const wasFree = this.isFree;
    this.isFree = isFree(session);
    if (this.isFree && wasFree === false) {
      this.freeSince = Date.now();
      setTimeout(() => this.checkLost(), SETTLE_MS + TIMER_MS);
    }
    // The status comes once a second, and a chat can have thousands of rows.
    if (this.takeLost() || this.findWaiting() !== this.waiting?.id) this.showRows();
    else this.showFirst();
    this.running.update(isWorking(session));
    // A session that starts has no turn yet.
    this.stop.update(status === "working");
    this.running.showStop(this.stop);
    // A question needs the place, and it moves the end of the chat in any case.
    this.running.element.hidden = asks;
    this.composer.element.hidden = asks || isGone;
    this.composer.allow(this.isFree);
    this.note.hidden = !isGone;
    this.start.hidden = status !== "exited" || role === undefined;
    if (status === "queued") this.note.textContent = "This task waits for a free slot.";
    else this.note.textContent = role === "lead" ? "This lead does not run." : "Claude does not run in this session any more.";
    if (followsEnd) this.scrollToEnd();
  }

  lost(): void {
    this.running.update(false);
    this.stop.update(false);
    this.running.showStop(this.stop);
    if (this.first) this.first.hidden = true;
  }

  /** Runs a change of the size of the chat. The end of the chat stays visible. */
  resize(change: () => void): void {
    const followsEnd = this.isNearEnd();
    change();
    if (followsEnd) this.scrollToEnd();
  }

  /** Runs a change of the width of the text. The line that the user reads stays at its place. */
  changeWidth(change: () => void): void {
    this.resize(() => this.place.keep(change));
  }

  close(): void {
    this.isOpen = false;
    this.closed.abort();
    this.running.close();
    this.minimap.close();
    this.minimapButton.close();
    this.composer.onChange = () => {};
  }

  /** Escape stops the turn, as in the terminal. It works everywhere in the page of the chat, but not behind a dialog. */
  private key(event: KeyboardEvent): void {
    if (!this.stop.isPossible || !isStopKey(event) || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    void this.stop.press();
  }

  receive({ reset, earlier, rows }: ChatUpdate): void {
    this.hasRows = true;
    const followsEnd = reset ? this.rows.size === 0 || this.isNearEnd() : this.isNearEnd();
    if (reset) {
      this.rows.clear();
      this.earlier.textContent = `Show ${earlier} earlier messages`;
      this.earlier.hidden = earlier === 0;
    }
    const first = this.rows.keys().next().value ?? 0;
    // The result of an old tool call can come for a row that the page does not have.
    for (const row of rows) if (row.id >= first) this.rows.set(row.id, row);
    // Before the page draws, so that a prompt never shows twice.
    this.composer.sent.confirm(rows);
    this.showRows();
    if (followsEnd) this.scrollToEnd();
  }

  /**
   * If the transcript does not seem to get a prompt, a new connection brings all rows and then the status, and `takeLost`
   * decides. The present connection can be broken without an error, for example after a sleep of the computer. A hidden
   * page gets a new connection when the user comes back.
   */
  private checkLost(): void {
    if (this.isOpen && !document.hidden && this.isFree && !this.composer.isSending && this.composer.sent.areLost(Date.now(), this.freeSince)) this.reconnect();
  }

  /** Puts the prompts that the transcript does not get back into the field. Only for a status that came after the rows. */
  private takeLost(): boolean {
    // A command that is on its way would delete the text from the field.
    if (!this.hasRows || !this.isFree || this.composer.isSending) return false;
    const lost = this.composer.sent.takeLost(Date.now(), this.freeSince);
    this.composer.takeBack(lost);
    return lost.length > 0;
  }

  private findWaiting(): number | undefined {
    return this.asking && waitingTool([...this.rows.values()], this.asking.dialog)?.id;
  }

  private showRows(): void {
    const row = this.rows.get(this.findWaiting() ?? -1);
    this.waiting = row && { ...row, waits: true };
    const rows = [...this.rows.values()].map((row) => (row.id === this.waiting?.id ? this.waiting : row));
    this.list.update([...rows, ...this.composer.sent.rows(Date.now())]);
    this.showFirst();
    this.minimap.refresh();
  }

  private showFirst(): void {
    if (!this.first) return;
    const rows = this.hasRows ? Array.from(this.list.entries, ({ item }) => item) : undefined;
    this.first.hidden = !isFirstMessage(rows, this.isFree === true);
  }

  /** Takes files that the user drops anywhere on the chat. */
  private acceptDrops(): void {
    const { element, composer } = this;
    element.ondragover = (event) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      // Without this, the browser leaves the page and opens the file.
      event.preventDefault();
      composer.element.classList.add("drop");
    };
    element.ondragleave = ({ relatedTarget }) => {
      if (!element.contains(relatedTarget as Node | null)) composer.element.classList.remove("drop");
    };
    element.ondrop = (event) => {
      composer.element.classList.remove("drop");
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      if (!composer.element.hidden) composer.addFiles([...event.dataTransfer.files]);
    };
  }

  private isNearEnd(): boolean {
    // News must not pull the block away from the mouse.
    if (this.minimap.isHeld) return false;
    const { scrollTop, scrollHeight, clientHeight } = this.scroll;
    return scrollHeight - scrollTop - clientHeight < NEAR_END_PX;
  }

  private scrollToEnd(): void {
    this.scroll.scrollTop = this.scroll.scrollHeight;
  }
}

/** The text field. The element stays the same for each status, so that the user can write on while Claude works. */
class Composer {
  readonly element: HTMLFormElement;
  readonly sent = new SentPrompts();
  /** Runs after a change of `sent`. */
  onChange: (isNew: boolean) => void = () => {};
  private readonly send = h("button", { class: "primary round", "aria-label": "Send", title: "Send (Enter)" }, icon("up"));
  private readonly hint = h("small");
  private readonly text: HTMLTextAreaElement;
  private readonly files = new Attachments();
  private isAllowed = false;
  isSending = false;
  /** What the user wrote for each prompt in `sent`. */
  private readonly written = new WeakMap<SentPrompt, { text: string; files: Attachment[] }>();
  /** True while the field keeps a text that is on its way. */
  private isLocked = false;

  constructor(id: string) {
    const text = (this.text = h("textarea", { rows: 2 }));
    this.address(id.replace(/\/lead$/, ""));
    this.element = h("form", { class: "composer" }, this.files.element, text, h("div", {}, this.files.button, this.files.input, this.hint, this.send));
    text.onkeydown = (event) => {
      const action = chatActionOf(event, matchMedia("(hover: none)").matches);
      if (action === undefined) return;
      // Also if the prompt cannot go out now: the key never adds a new line.
      event.preventDefault();
      if (action === "send" && !this.send.disabled) this.element.requestSubmit();
    };
    text.onpaste = (event) => {
      const files = pastedFiles(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      this.addFiles(files);
    };
    this.element.onsubmit = async (event) => {
      event.preventDefault();
      if (text.value.trim() === "" && this.files.isEmpty) return;
      this.isSending = true;
      // Claude Code runs a command itself, and many of them are never in the conversation.
      await (text.value.startsWith("/") ? this.sendCommand(id) : this.sendPrompt(id));
      this.isSending = false;
      this.show();
      this.onChange(false);
    };
  }

  /** Shows who gets the message. */
  address(name: string): void {
    this.text.placeholder = `Message to ${name}`;
    this.text.setAttribute("aria-label", this.text.placeholder);
  }

  /** The text stays in the field until Claude Code has it. */
  private async sendCommand(id: string): Promise<void> {
    this.isLocked = true;
    this.show();
    if (await this.submit(id, this.text.value, this.files.all)) {
      this.text.value = "";
      this.files.clear();
    }
    this.isLocked = false;
  }

  /** The prompt goes to the end of the chat at once, and the field is free for the next text. */
  private async sendPrompt(id: string): Promise<void> {
    const [text, files] = [this.text.value, this.files.all];
    const showFiles = () => files.map((file) => chatFile(id, file));
    const prompt = this.sent.add(text, showFiles());
    this.written.set(prompt, { text, files });
    this.text.value = "";
    this.files.clear();
    this.show();
    this.onChange(true);
    const isSent = await this.submit(id, text, files, () => {
      prompt.files = showFiles();
      if (files.length > 0) this.onChange(false);
    });
    if (isSent) {
      prompt.sent = Date.now();
      setTimeout(() => this.onChange(false), LATE_MS + TIMER_MS);
    } else {
      this.sent.remove(prompt);
      this.putBack([prompt]);
    }
  }

  /** Takes the prompts that Claude Code did not write to the transcript, for example because a hook of the user blocked them. */
  takeBack(prompts: SentPrompt[]): void {
    if (prompts.length === 0) return;
    this.putBack(prompts);
    const [messages, are] = prompts.length === 1 ? ["message", "It is"] : ["messages", "They are"];
    showNotice(`The conversation does not have your last ${messages}. ${are} in the message field again.`, true);
  }

  /** Puts prompts before what the user has written since then, with their files. The cursor stays where it is in that text. */
  private putBack(prompts: SentPrompt[]): void {
    const written = prompts.flatMap((prompt) => this.written.get(prompt) ?? []);
    const text = written.flatMap(({ text }) => (text.trim() === "" ? [] : [text])).join("\n\n");
    const { value, selectionStart, selectionEnd } = this.text;
    const [isEmpty, isOnlyFiles] = [value.trim() === "", text === ""];
    const before = isEmpty ? text : isOnlyFiles ? "" : `${text}\n\n`;
    this.text.value = isEmpty ? text : before + value;
    // In Safari, this would also give the focus to the field.
    if (document.activeElement === this.text) this.text.setSelectionRange(before.length + selectionStart, before.length + selectionEnd);
    this.files.putBack(written.flatMap(({ files }) => files));
  }

  addFiles(files: File[]): void {
    // The page clears the field after a command, and a file that comes now would be lost.
    if (this.isLocked) showNotice("Wait until the command is sent, then add the files.", true);
    else void this.files.add(files);
  }

  /** Takes the text of an answer whose question is gone. */
  keep(text: string): void {
    const { value } = this.text;
    this.text.value = value.trim() === "" ? text : `${value}\n\n${text}`;
    showNotice("The question is gone. orc did not send your text: it is in the message field of the chat.");
  }

  /** The user must put in their own path or name, so the example does not go out by itself. */
  takeExample(example: Example): void {
    // The page clears the field after a command.
    if (this.isLocked) return;
    const { value, start, end } = withExample(this.text.value, example);
    this.text.value = value;
    // First the selection, because the focus scrolls to it.
    this.text.setSelectionRange(start, end);
    this.text.focus();
  }

  /** Uploads the files and sends the prompt. Shows an error and returns false after it. */
  private async submit(id: string, text: string, attachments: Attachment[], onUploaded = () => {}): Promise<boolean> {
    let files: string[];
    try {
      files = await this.files.upload(id, attachments, (progress) => (this.hint.textContent = progress));
      onUploaded();
    } catch (error) {
      showNotice((error as Error).message, true);
      return false;
    }
    return act("send", { session: id, text, files }, true);
  }

  /** A prompt in the middle of a turn could mix with what somebody types in the terminal. */
  allow(isAllowed: boolean): void {
    this.isAllowed = isAllowed;
    this.show();
  }

  private show(): void {
    this.send.disabled = !this.isAllowed || this.isSending;
    this.text.readOnly = this.isLocked;
    this.files.button.disabled = this.isLocked;
    this.files.element.inert = this.isLocked;
    // The hint shows the progress of an upload.
    if (!this.isSending) this.hint.textContent = this.isAllowed ? "" : "You can send when the turn is done.";
  }
}

function firstHint(onExample: (example: Example) => void): HTMLElement {
  const examples = EXAMPLES.map((example) => button(example.text, () => onExample(example)));
  return h("div", { class: "first", hidden: true }, ...ABOUT.map((text) => h("p", {}, text)), h("div", {}, ...examples));
}

function rowElement(row: ShownRow): HTMLElement {
  const title = row.time === undefined ? undefined : new Date(row.time).toLocaleString();
  switch (row.kind) {
    case "prompt":
      return h(
        "div",
        { class: row.note === undefined ? "prompt" : row.isLate ? "prompt sent late" : "prompt sent", "data-from": row.from, title },
        h("strong", {}, SENDERS[row.from]),
        row.text !== "" && h("p", {}, row.text),
        row.files && h("div", { class: "files" }, ...row.files.map(fileElement)),
        row.note !== undefined && h("small", {}, row.note),
      );
    case "answer":
      return h("div", { class: "answer", title }, markdown(row.text, row.pictures));
    case "event":
      return row.detail === undefined
        ? h("p", { class: row.failed ? "event failed" : "event", title }, row.text)
        : h("details", { class: "event", title }, h("summary", {}, row.text), h("pre", {}, row.detail));
    case "tool": {
      const state = row.waits ? "waits" : row.result === undefined ? "running" : row.failed ? "failed" : "";
      return h(
        "details",
        { class: `tool ${state}`, title },
        h("summary", {}, h("b", {}, row.name), h("code", {}, row.summary), state !== "" && h("i", {}, row.waits ? "waits for you" : state)),
        h("pre", {}, row.input),
        row.result !== undefined && h("pre", { class: "result" }, row.result || "(no output)"),
      );
    }
  }
}

/** An image, or the name of another file. A click opens the image in a popup, or saves the file. Before the upload there is only the name. */
function fileElement({ name, url, isImage }: ChatFile): HTMLElement {
  if (url === "") return h("span", {}, name);
  if (!isImage) return h("a", { href: url, download: name }, name);
  const image = h("img", { loading: "lazy", alt: name, src: url });
  const link = imageLink({ url, text: name, file: name }, image);
  // `orc` removes the files of a lead after 30 days.
  image.onerror = () => link.replaceWith(h("span", {}, `${name} (not available)`));
  return link;
}
