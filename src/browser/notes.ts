import type { DiffHunk, DiffLine, SessionView } from "../web/api.ts";
import { act } from "./client.ts";
import { h } from "./dom.ts";
import { composeReview, type Note, noteKey } from "./review.ts";
import { count, isFree, isWorking, needsUser } from "./status.ts";

/** The unsent notes by session. They are only in the page, so they survive a change of the view, but not a reload. */
const drafts = new Map<string, Map<string, Note>>();

const MARKS = { same: " ", added: "+", removed: "-" };

export interface NotesOptions {
  /** Runs after the session has got the notes. */
  onSent: () => void;
  /** Shows a text of the diff. Without it, the text goes in as it is. */
  show?: (text: string) => (Node | string)[];
}

/** The lines of a diff. A click on a line adds a note, and all notes go to the session as one prompt. */
export class Notes {
  readonly hint = h("p", { class: "hint" });
  readonly send: HTMLButtonElement;
  private readonly id: string;
  private readonly options: NotesOptions;
  private readonly notes: Map<string, Note>;
  /** An element stays the same when the lines draw again, so that a note keeps its cursor. */
  private readonly elements = new Map<string, HTMLElement>();
  /** The notes whose line shows now. */
  private readonly placed = new Set<string>();
  private canSend = false;
  /** Says why the notes cannot go out. */
  private reason = "";

  constructor(id: string, options: NotesOptions) {
    this.id = id;
    this.options = options;
    this.notes = drafts.get(id) ?? new Map();
    drafts.set(id, this.notes);
    this.send = h("button", { type: "button", class: "primary", onclick: () => void this.sendAll() }, "Send review");
    this.showCount();
  }

  update(session: SessionView): void {
    // While a turn runs, they wait in the queue of Claude Code, as a message in the chat does.
    this.canSend = isFree(session) || isWorking(session);
    this.reason = needsUser(session) ? "You can send after your answer to the question." : "You can send when the session runs.";
    this.showCount();
  }

  /** The number of notes, also of those without a text. */
  get size(): number {
    return this.notes.size;
  }

  /** The notes with a text. */
  get ready(): Note[] {
    return [...this.notes.values()].filter(({ text }) => text.trim() !== "");
  }

  clear(): void {
    this.notes.clear();
    this.elements.clear();
    this.showCount();
  }

  /** Draws lines in the place of all lines from before. `draw` makes them with `hunk`. A note keeps the focus. */
  redraw(draw: () => void): void {
    const field = document.activeElement;
    this.placed.clear();
    draw();
    if (field instanceof HTMLTextAreaElement && field !== document.activeElement && field.isConnected) field.focus({ preventScroll: true });
  }

  hunk(path: string, { heading, lines }: DiffHunk): HTMLElement {
    const element = h("div", { class: "hunk" }, h("p", { class: "heading" }, ...this.show(heading)));
    for (const line of lines) {
      const row = this.line(line, () => this.open(path, line, row));
      element.append(row);
      const key = noteKey(path, line);
      const note = this.notes.get(key);
      if (note) {
        this.placed.add(key);
        element.append(this.element(key, note));
      }
    }
    return element;
  }

  /** The notes whose line is not there, so that the user can still send or delete them. Call it after `hunk`. */
  others(title: string): HTMLElement | undefined {
    const others = [...this.notes].filter(([key]) => !this.placed.has(key));
    if (others.length === 0) return undefined;
    const rows = others.map(([key, note]) => h("div", {}, h("code", {}, ...this.show(`${note.path}:${note.line.line} ${note.line.text.trim()}`)), this.element(key, note)));
    return h("section", {}, h("p", { class: "hint" }, title), ...rows);
  }

  private show(text: string): (Node | string)[] {
    return this.options.show?.(text) ?? [text];
  }

  private line({ kind, line, text }: DiffLine, open: () => void): HTMLElement {
    const number = h("button", { type: "button", "aria-label": `Add a note on line ${line}` }, String(line));
    const row = h("div", { class: `line ${kind}` }, number, h("code", {}, MARKS[kind], ...this.show(text)));
    row.onclick = () => {
      // The end of a text selection is a click too.
      if (getSelection()?.isCollapsed ?? true) open();
    };
    return row;
  }

  private open(path: string, line: DiffLine, row: HTMLElement): void {
    const key = noteKey(path, line);
    if (!this.notes.has(key)) {
      const note: Note = { path, line, text: "" };
      this.notes.set(key, note);
      this.placed.add(key);
      row.after(this.element(key, note));
      this.showCount();
    }
    row.nextElementSibling?.querySelector("textarea")?.focus();
  }

  private element(key: string, note: Note): HTMLElement {
    const old = this.elements.get(key);
    if (old) return old;
    const text = h("textarea", { rows: 2, value: note.text, "aria-label": `Note on ${note.path}:${note.line.line}`, placeholder: "Your note" });
    const remove = h("button", { type: "button" }, "Delete");
    const element = h("div", { class: "note" }, text, remove);
    text.oninput = () => {
      note.text = text.value;
      this.showCount();
    };
    remove.onclick = () => {
      this.notes.delete(key);
      this.elements.delete(key);
      element.remove();
      this.showCount();
    };
    this.elements.set(key, element);
    return element;
  }

  private showCount(): void {
    const notes = this.ready.length;
    this.send.disabled = notes === 0 || !this.canSend;
    this.send.dataset.notes = String(notes);
    if (notes === 0) this.hint.textContent = "Select a line to add a note.";
    else this.hint.textContent = `${count(notes, "note")}${this.canSend ? "" : `. ${this.reason}`}`;
  }

  private async sendAll(): Promise<void> {
    this.send.disabled = true;
    if (await act("send", { session: this.id, text: composeReview(this.ready) }, true)) {
      this.clear();
      this.options.onSent();
    }
    this.showCount();
  }
}
