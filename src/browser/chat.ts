import type { ChatFile, ChatQuote, ChatRow, ChatUpdate, DomainView, Overview, PromptRow, QueuedView, SessionView } from "../web/api.ts";
import { CONFIG_LEAD } from "../web/shared.ts";
import { type Attachment, Attachments, chatFile, pastedFiles } from "./attachments.ts";
import { act, button, LINK_NOTICE_MS, run, showNotice } from "./client.ts";
import { dialogPanel, endOldField, type Question } from "./dialog.ts";
import { h, List } from "./dom.ts";
import { ABOUT, type Example, EXAMPLES, isFirstMessage, withExample } from "./first.ts";
import { icon } from "./icons.ts";
import { imageLink } from "./image-popup.ts";
import { chatActionOf, isStopKey } from "./keys.ts";
import { markdown } from "./markdown.ts";
import { deliver, type Delivery, recipientLabel, waitText } from "./mention.ts";
import { Minimap } from "./minimap.ts";
import { MinimapButton } from "./minimap-button.ts";
import { ReadingPlace } from "./place.ts";
import { findQuoted, quoteOf } from "./quote-texts.ts";
import { type Names, namesOf, quoteBlock, quoteButton, QuoteField, showMessage, TappedMessage } from "./quotes.ts";
import { LeadList, Recipients } from "./recipients.ts";
import { RunningLine } from "./running.ts";
import { SelectedPart } from "./selection.ts";
import { LATE_MS, type SentPrompt, SentPrompts, type SentState, SETTLE_MS } from "./sent.ts";
import type { Tab } from "./session.ts";
import { domainLabel, isFree, isWorking, labelOfName, needsUser } from "./status.ts";
import { TurnStop } from "./stop.ts";
import { waitingTool } from "./waiting.ts";

const SENDERS = { user: "You", lead: "Lead", orc: "orc" };
/** What a prompt without a row in the transcript says. "queued" is the tooltip of an icon. */
const SENT_TEXTS: Record<SentState, string> = {
  sending: "Sending",
  queued: "Queued: Claude reads it at the next step",
  late: "Sent, but not in the conversation yet",
};
const UNREAD_TEXT = "Claude did not read this: the session ended before";
/**
 * A row of the chat. `waits` is true for a tool call that needs an answer of the user. `sent` is for a prompt that is not
 * in the transcript yet, and `queue` for one in the queue of Claude Code: its number there. `names` is for a prompt with quotes: who wrote the messages of their chat. `origin` is the name
 * of the chat where the user wrote a message that came as mail.
 */
type ShownRow = ChatRow & { waits?: boolean; sent?: SentState; queue?: number; names?: Names; origin?: string };

/** The page follows the end of the chat if the user is this close to it. */
const NEAR_END_PX = 80;
/** A timer can be some ms early. */
const TIMER_MS = 50;

/**
 * The text field of each session with its unsent text and files. They are only in the page, so they survive a change
 * of the view, but not a reload. A second field for a session could send a prompt twice while the first one uploads.
 */
const composers = new Map<string, Composer>();
/** The original of a quote that the user wants to see in another chat, which is about to open. */
let nextJump: { session: string; quote: ChatQuote } | undefined;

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
  /** What Claude has not read yet. */
  private queued: QueuedView[] = [];
  /** True if the session does not run, so that nobody reads the queue. */
  private isGone = false;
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
  /** Asks the server for the rows that the page does not have yet. */
  private readonly loadAll: () => void;
  private readonly selected: SelectedPart;
  /** Where the chat was when it did not follow its end because of a selection. */
  private heldAt: number | undefined;
  /** The message that the user wants to see, as long as the page waits for its row. */
  private wanted: ChatQuote | undefined;
  private domains: DomainView[] = [];

  /** `above` stands above the text field, except while Claude asks a question. */
  constructor(id: string, loadAll: () => void, reconnect: () => void, above?: HTMLElement) {
    this.reconnect = reconnect;
    this.loadAll = loadAll;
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
    new TappedMessage(rows);
    const quote = (quote: ChatQuote) => this.resize(() => this.composer.addQuote(quote));
    const actions = { quote, jump: (quote: ChatQuote, chat = id) => (chat === id ? this.jumpTo(quote) : openQuoted(chat, quote)) };
    if (nextJump?.session === id) this.wanted = nextJump.quote;
    nextJump = undefined;
    this.list = new List(rows, ({ id, queue }) => (queue === undefined ? String(id) : `queue ${queue}`), (row) => rowElement(row, actions));
    this.selected = new SelectedPart(this.scroll, rows, () => this.list.entries, { onQuote: quote, onEnd: () => this.followAgain() });
    this.running.element.prepend(this.selected.inLine);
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

  update(session: SessionView, domain: DomainView, overview: Overview): void {
    this.composer.know(overview);
    const labels = (domains: DomainView[]) => domains.map(domainLabel).join("\n");
    const isNamed = labels(this.domains) !== labels(overview.domains);
    this.domains = overview.domains;
    // A worker keeps its id here, also with a name from /rename.
    const isRenamed = this.composer.address(session.name === "lead" ? domainLabel(domain) : session.id);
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
    const isEnd = isGone !== this.isGone;
    this.isGone = isGone;
    // The status comes once a second, and a chat can have thousands of rows.
    if (this.takeLost() || isEnd || this.findWaiting() !== this.waiting?.id || isRenamed || isNamed) this.showRows();
    else this.showFirst();
    this.running.update(isWorking(session));
    // A session that starts has no turn yet.
    this.stop.update(status === "working");
    this.running.showStop(this.stop);
    // A question needs the place, and it moves the end of the chat in any case.
    this.running.element.hidden = asks;
    this.composer.element.hidden = asks || isGone;
    // Without a text field, no message has a button.
    this.element.classList.toggle("can-quote", !this.composer.element.hidden);
    this.composer.allow(this.isFree, isWorking(session));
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
    this.selected.close();
    this.composer.onChange = () => {};
  }

  /** Escape stops the turn, as in the terminal. It works everywhere in the page of the chat, but not behind a dialog. */
  private key(event: KeyboardEvent): void {
    if (!this.stop.isPossible || !isStopKey(event) || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    void this.stop.press();
  }

  receive({ reset, earlier, rows, queued }: ChatUpdate): void {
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
    this.queued = queued;
    this.composer.sent.confirm(rows, queued);
    this.showRows();
    if (followsEnd) this.scrollToEnd();
    const { wanted } = this;
    if (reset && wanted) {
      this.wanted = undefined;
      this.jumpTo(wanted, earlier > 0);
    }
  }

  /** Shows the original of a quote. `canLoad` is false if a new try would bring no more rows. */
  private jumpTo(quote: ChatQuote, canLoad = !this.earlier.hidden): void {
    const id = findQuoted(this.rows.values(), quote)?.id;
    const entry = id === undefined ? undefined : [...this.list.entries].find(({ item }) => item.id === id);
    if (entry) return showMessage(this.scroll, entry.element, quote);
    if (!canLoad) return showNotice("This message is not in the conversation any more.");
    this.wanted = quote;
    this.loadAll();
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
    this.list.update([...rows, ...this.queuedRows(), ...this.composer.sent.rows(Date.now())].map((row) => (row.kind === "prompt" && (row.quotes || row.mail) ? this.withNames(row) : row)));
    this.showFirst();
    this.minimap.refresh();
  }

  /** They stand at the end, until Claude reads them. Without a time, because their place in the conversation is open. */
  private queuedRows(): ShownRow[] {
    const rows = this.queued.flatMap(({ id, prompt }): ShownRow[] => (prompt ? [{ id, queue: id, ...prompt, ...(this.isGone ? { isUnread: true } : { sent: "queued" }) }] : []));
    // The page can have the text of these itself.
    const more = this.composer.sent.unknown - this.composer.sent.size;
    if (more <= 0 || this.isGone) return rows;
    const others = rows.length + this.composer.sent.size > 0 ? " more" : "";
    const text = more === 1 ? `1${others} message waits. Its text shows when Claude reads it.` : `${more}${others} messages wait. Their texts show when Claude reads them.`;
    return [...rows, { id: 0, queue: 0, kind: "event", text }];
  }

  /** The chat of a lead has the name of its domain, and the one of a worker its id. */
  private withNames(row: ShownRow & PromptRow): ShownRow {
    const chat = row.mail?.chat;
    if (chat === undefined) return { ...row, names: namesOf(this.composer.name) };
    const [domain = "", session] = chat.split("/");
    const lead = labelOfName(domain, this.domains);
    const origin = session === "lead" ? lead : chat;
    return { ...row, origin, names: namesOf(origin, `Lead of ${lead}`) };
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
    const isNear = scrollHeight - scrollTop - clientHeight < NEAR_END_PX;
    // They must not move the text that the user selects either.
    if (!isNear || !this.selected.isActive) return isNear;
    this.heldAt = scrollTop;
    return false;
  }

  /** After a selection, the chat goes to its new end, but not if the user has scrolled since then. */
  private followAgain(): void {
    if (this.heldAt === this.scroll.scrollTop) this.scrollToEnd();
    this.heldAt = undefined;
  }

  private scrollToEnd(): void {
    this.scroll.scrollTop = this.scroll.scrollHeight;
  }
}

/** What the user has written for one message. */
interface Written {
  text: string;
  files: Attachment[];
  quotes: ChatQuote[];
}

/** The text field. The element stays the same for each status, so that the user can write on while Claude works. */
class Composer {
  readonly element: HTMLFormElement;
  readonly sent = new SentPrompts();
  /** Runs after a change of `sent`. */
  onChange: (isNew: boolean) => void = () => {};
  private readonly send = h("button", { class: "primary round" }, icon("up"));
  private readonly hint = h("small");
  private readonly text: HTMLTextAreaElement;
  private readonly files = new Attachments();
  private readonly quotes = new QuoteField(() => this.text.focus());
  private readonly recipients = new Recipients(() => this.changeReceiver(), () => this.text.focus());
  private readonly leads: LeadList;
  /** The last one that the page got. */
  private overview: Pick<Overview, "domains" | "daemon"> = { domains: [], daemon: true };
  /** The session of the chat. It gets the message if there are no recipients. */
  name = "";
  private isFree = false;
  /** True while a turn runs. A prompt then waits in the queue of Claude Code. */
  private isBusy = false;
  isSending = false;
  /** What the user wrote for each prompt in `sent`. */
  private readonly written = new WeakMap<SentPrompt, Written>();
  /** What came back for the session of the chat while the field has a message to other leads. It must not go to them. */
  private held: Written[] = [];
  /** True while the field keeps a text that is on its way. */
  private isLocked = false;

  constructor(id: string) {
    const text = (this.text = h("textarea", { rows: 2 }));
    this.leads = new LeadList(text, id, (domain) => this.recipients.add(domain));
    this.address(id.replace(/\/lead$/, ""));
    this.element = h("form", { class: "composer" }, this.leads.element, this.recipients.element, this.quotes.element, this.files.element, text, h("div", {}, this.files.button, this.files.input, this.hint, this.send));
    text.onkeydown = (event) => {
      if (this.leads.key(event)) return;
      const action = chatActionOf(event, matchMedia("(hover: none)").matches);
      if (action === undefined) return;
      // Also if the prompt cannot go out now: the key never adds a new line.
      event.preventDefault();
      if (action === "send" && !this.send.disabled) this.element.requestSubmit();
    };
    text.addEventListener("input", () => this.show());
    text.onpaste = (event) => {
      const files = pastedFiles(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      this.addFiles(files);
    };
    this.element.onsubmit = async (event) => {
      event.preventDefault();
      if (!this.isComplete()) return;
      this.isSending = true;
      if (!this.recipients.isEmpty) await this.sendToLeads(id);
      // Claude Code runs a command itself, and many of them are never in the conversation.
      else await (text.value.startsWith("/") ? this.sendCommand(id) : this.sendPrompt(id));
      this.isSending = false;
      this.show();
      this.onChange(false);
    };
  }

  /** Says why a message cannot go out. An empty one needs no words. */
  private isComplete(): boolean {
    const { value } = this.text;
    const isEmpty = value.trim() === "" && this.files.isEmpty;
    // As mail it would be only a text, and the lead would not run it.
    const isForeign = value.startsWith("/") && !this.recipients.isEmpty;
    if (this.quotes.isEmpty && !isForeign) return !isEmpty;
    if (isForeign) showNotice(`A command only works in the session of this chat, ${this.name}. Remove the recipients, or begin the text with another character.`, true);
    else if (isEmpty) showNotice("Write what you want to say about the quote.");
    // With a quote before it, Claude Code would not run it.
    else if (value.startsWith("/")) showNotice("A command cannot have a quote. Remove the quotes, or begin the text with another character.", true);
    else return true;
    this.text.focus();
    return false;
  }

  /** Takes the present leads. */
  know(overview: Overview): void {
    this.overview = overview;
    this.recipients.update(overview.domains);
    this.leads.update(overview.domains);
  }

  /** Takes the name of the session. Returns true after a change. */
  address(name: string): boolean {
    if (name === this.name) return false;
    this.name = name;
    this.quotes.rename(name);
    this.showReceiver();
    return true;
  }

  /** The field says at every time who gets the message. */
  private showReceiver(): void {
    const names = this.recipients.isEmpty ? this.name : this.recipients.names;
    this.text.placeholder = `Message to ${names}`;
    this.text.setAttribute("aria-label", this.text.placeholder);
    this.send.setAttribute("aria-label", `Send to ${names}`);
    this.send.title = `Send to ${names} (Enter)`;
  }

  private changeReceiver(): void {
    this.showReceiver();
    if (this.recipients.isEmpty && this.held.length > 0) this.bringBack(this.held.splice(0));
    this.show();
  }

  /**
   * Sends the message as mail. Only the recipients get it, so it never stands in this chat. The text stays in the field
   * until then, so that nothing that the user writes in the meantime can go to a wrong lead.
   */
  private async sendToLeads(id: string): Promise<void> {
    this.isLocked = true;
    this.show();
    const { text, files, quotes } = { text: this.text.value, files: this.files.all, quotes: this.quotes.all };
    const delivery = await deliver(this.recipients.all, async (domain) => {
      const names = await this.files.upload(`${domain}/lead`, files, (progress) => (this.hint.textContent = progress || "Sending…"));
      await run("mail", { domain, chat: id, text, files: names, quotes });
    });
    this.isLocked = false;
    this.showDelivery(delivery);
    const { failed } = delivery;
    if (failed.length === 0) {
      this.text.value = "";
      this.files.clear();
      this.quotes.clear();
    }
    // One that has the message does not get it again.
    this.recipients.set(failed.map(({ to }) => to));
  }

  private showDelivery({ sent, failed }: Delivery): void {
    const { domains, daemon } = this.overview;
    const labelOf = (name: string) => recipientLabel(name, domains);
    if (sent.length > 0) {
      const links = sent.flatMap((name, i) => [i === 0 ? "" : i === sent.length - 1 ? " and " : ", ", h("a", { href: chatLink(`${name}/lead`) }, labelOf(name))]);
      const wait = waitText(sent, domains, daemon);
      showNotice(["Sent to ", ...links, wait === undefined ? "" : `. ${wait}`], false, LINK_NOTICE_MS);
    }
    for (const { to, reason } of failed) showNotice(`Not sent to ${labelOf(to)}: ${reason.replace(/\.$/, "")}. The message is still in the field.`, true);
  }

  /** The text stays in the field until Claude Code has it. */
  private async sendCommand(id: string): Promise<void> {
    this.isLocked = true;
    this.show();
    if (await this.submit(id, { text: this.text.value, files: this.files.all, quotes: [] })) {
      this.text.value = "";
      this.files.clear();
    }
    this.isLocked = false;
  }

  /** The prompt goes to the end of the chat at once, and the field is free for the next text. */
  private async sendPrompt(id: string): Promise<void> {
    const written: Written = { text: this.text.value, files: this.files.all, quotes: this.quotes.all };
    const { text, files, quotes } = written;
    const showFiles = () => files.map((file) => chatFile(id, file));
    const prompt = this.sent.add(text, showFiles(), quotes, this.isBusy);
    this.written.set(prompt, written);
    this.text.value = "";
    this.files.clear();
    this.quotes.clear();
    this.show();
    this.onChange(true);
    const isSent = await this.submit(id, written, () => {
      prompt.files = showFiles();
      if (files.length > 0) this.onChange(false);
    });
    if (isSent) {
      prompt.sent = Date.now();
      setTimeout(() => this.onChange(false), LATE_MS + TIMER_MS);
    } else {
      this.sent.remove(prompt);
      this.bringBack(this.writtenFor([prompt]));
    }
  }

  /** Takes the prompts that Claude Code did not write to the transcript, for example because a hook of the user blocked them. */
  takeBack(prompts: SentPrompt[]): void {
    if (prompts.length === 0) return;
    const [messages, are] = prompts.length === 1 ? ["message", "It is"] : ["messages", "They are"];
    showNotice(`The conversation does not have your last ${messages}.${this.recipients.isEmpty ? ` ${are} in the message field again.` : ""}`, true);
    this.bringBack(this.writtenFor(prompts));
  }

  private writtenFor(prompts: SentPrompt[]): Written[] {
    return prompts.flatMap((prompt) => this.written.get(prompt) ?? []);
  }

  /**
   * Puts messages before what the user has written since then, with their files and quotes. The cursor stays where it is in
   * that text. If that text is for other leads, the messages wait.
   */
  private bringBack(written: Written[]): void {
    if (!this.recipients.isEmpty) {
      this.held.push(...written);
      return showNotice(`Your text for ${this.name} waits. It comes back into the message field after your message to ${this.recipients.names}.`, true);
    }
    const text = written.flatMap(({ text }) => (text.trim() === "" ? [] : [text])).join("\n\n");
    const { value, selectionStart, selectionEnd } = this.text;
    const [isEmpty, isOnlyFiles] = [value.trim() === "", text === ""];
    const before = isEmpty ? text : isOnlyFiles ? "" : `${text}\n\n`;
    this.text.value = isEmpty ? text : before + value;
    // In Safari, this would also give the focus to the field.
    if (document.activeElement === this.text) this.text.setSelectionRange(before.length + selectionStart, before.length + selectionEnd);
    this.files.putBack(written.flatMap(({ files }) => files));
    this.quotes.putBack(written.flatMap(({ quotes }) => quotes));
  }

  addQuote(quote: ChatQuote): void {
    // The page clears the field after a message to another lead.
    if (this.isLocked) return showNotice("Wait until the message is sent, then add the quote.", true);
    this.quotes.add(quote);
    this.text.focus();
  }

  addFiles(files: File[]): void {
    // The page clears the field after a command or a message to another lead, and a file that comes now would be lost.
    if (this.isLocked) showNotice("Wait until the message is sent, then add the files.", true);
    else void this.files.add(files);
  }

  /** Takes the text of an answer whose question is gone. */
  keep(text: string): void {
    if (!this.recipients.isEmpty) return this.bringBack([{ text, files: [], quotes: [] }]);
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
  private async submit(id: string, { text, files: attachments, quotes }: Written, onUploaded = () => {}): Promise<boolean> {
    let files: string[];
    try {
      files = await this.files.upload(id, attachments, (progress) => (this.hint.textContent = progress));
      onUploaded();
    } catch (error) {
      showNotice((error as Error).message, true);
      return false;
    }
    return act("send", { session: id, text, files, quotes }, true);
  }

  allow(isFree: boolean, isBusy: boolean): void {
    [this.isFree, this.isBusy] = [isFree, isBusy];
    this.show();
  }

  private show(): void {
    // Claude Code opens some commands at once, over the turn, and keeps others for its end.
    const mustWait = this.isBusy && this.text.value.startsWith("/");
    // Mail waits in the inbox of the other lead, so it does not depend on this session.
    const isPossible = this.isFree || (this.isBusy && !mustWait) || !this.recipients.isEmpty;
    this.send.disabled = !isPossible || this.isSending;
    this.text.readOnly = this.isLocked;
    this.files.button.disabled = this.isLocked;
    for (const { element } of [this.recipients, this.quotes, this.files]) element.inert = this.isLocked;
    // The hint shows the progress of an upload.
    if (!this.isSending) this.hint.textContent = mustWait && !isPossible ? "You can send a command when the turn is done." : "";
  }
}

function firstHint(onExample: (example: Example) => void): HTMLElement {
  const examples = EXAMPLES.map((example) => button(example.text, () => onExample(example)));
  return h("div", { class: "first", hidden: true }, ...ABOUT.map((text) => h("p", {}, text)), h("div", {}, ...examples));
}

interface QuoteActions {
  quote: (quote: ChatQuote) => void;
  /** `chat` is the session with the original. Undefined for the one of the page. */
  jump: (quote: ChatQuote, chat: string | undefined) => void;
}

const chatLink = (session: string) => `#/s/${session}/chat`;

/** Opens the other chat, which then shows the message, or says that it is not there any more. */
function openQuoted(session: string, quote: ChatQuote): void {
  nextJump = { session, quote };
  location.hash = chatLink(session);
}

/** Says that a message of the user came as mail. */
function originElement({ chat, subject }: NonNullable<PromptRow["mail"]>, origin: string | undefined): HTMLElement {
  if (chat !== undefined) return h("small", { class: "origin" }, "From the chat of ", h("a", { href: chatLink(chat) }, origin));
  return h("small", { class: "origin" }, subject === undefined ? "Mail" : `Mail: ${subject}`);
}

function rowElement(row: ShownRow, actions: QuoteActions): HTMLElement {
  const title = row.time === undefined ? undefined : new Date(row.time).toLocaleString();
  // Not for a prompt that is still on its way.
  const whole = row.sent === undefined ? quoteOf(row) : undefined;
  const quote = whole && quoteButton(() => actions.quote(whole));
  switch (row.kind) {
    case "prompt":
      return h(
        "div",
        { class: row.isUnread ? "prompt unread" : row.sent === undefined ? "prompt" : `prompt sent ${row.sent}`, "data-from": row.from, title },
        h("strong", {}, SENDERS[row.from]),
        row.mail && originElement(row.mail, row.origin),
        ...(row.quotes ?? []).map((quote) => {
          const title = row.origin === undefined ? "Show this message" : `Show this message in the chat of ${row.origin}`;
          return quoteBlock(quote, row.names ?? namesOf(""), title, () => actions.jump(quote, row.mail?.chat));
        }),
        row.text !== "" && h("p", {}, row.text),
        row.files && h("div", { class: "files" }, ...row.files.map(fileElement)),
        row.isUnread && h("small", {}, UNREAD_TEXT),
        row.sent && sentElement(row.sent),
        quote,
      );
    case "answer":
      return h("div", { class: "answer", title }, markdown(row.text, row.pictures), quote);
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

/** What stands beside a prompt without a row in the transcript. */
function sentElement(sent: SentState): HTMLElement {
  const text = SENT_TEXTS[sent];
  return sent === "queued" ? h("small", { title: text, role: "img", "aria-label": text }, icon("clock")) : h("small", {}, text);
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
