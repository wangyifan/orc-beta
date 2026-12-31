import type { DiffFile, DiffView, SessionView } from "../web/api.ts";
import { button, query } from "./client.ts";
import { h } from "./dom.ts";
import { Notes } from "./notes.ts";
import type { Tab } from "./session.ts";
import { count } from "./status.ts";

/** The changes of a worker. A click on a line adds a note, and all notes go to the worker as one prompt. */
export class ChangesTab implements Tab {
  readonly element: HTMLElement;
  private readonly id: string;
  private readonly notes: Notes;
  private readonly summary = h("p");
  private readonly files = h("div", { class: "diff" });
  private status = "";

  constructor(id: string) {
    this.id = id;
    this.notes = new Notes(id, { onSent: () => (location.hash = `#/s/${id}`) });
    this.element = h(
      "div",
      { class: "tab" },
      h("div", { class: "scroll" }, h("div", { class: "diff-summary" }, this.summary, button("Reload", () => this.load())), this.files),
      h("div", { class: "answer-area review" }, this.notes.hint, this.notes.send),
    );
    void this.load();
  }

  update(session: SessionView): void {
    // A reload could move the lines under a note that the user writes.
    if (this.status === "working" && session.status !== "working" && this.notes.size === 0) void this.load();
    this.status = session.status;
    this.notes.update(session);
  }

  private async load(): Promise<void> {
    let diff: DiffView;
    try {
      diff = await query<DiffView>("diff", { session: this.id });
    } catch (error) {
      this.summary.textContent = (error as Error).message;
      this.files.replaceChildren();
      return;
    }
    const [added, removed] = [sum(diff.files, "added"), sum(diff.files, "removed")];
    this.summary.textContent =
      diff.files.length === 0 ? `No changes against ${diff.base}.` : `${count(diff.files.length, "file")} against ${diff.base}, +${added} −${removed}`;
    this.notes.redraw(() => {
      const files = diff.files.map((file) => this.fileElement(file));
      // A note whose line is gone stays visible, so that the user can still send or delete it.
      const old = this.notes.others("Notes on lines that have changed since:");
      this.files.replaceChildren(...(old ? [old] : []), ...files);
    });
  }

  private fileElement({ path, oldPath, status, added, removed, uncommitted, note, hunks }: DiffFile): HTMLElement {
    const labels = [status === "changed" ? "" : status, uncommitted ? "uncommitted" : ""].filter(Boolean).join(", ");
    return h(
      "details",
      { class: "file", open: true },
      h(
        "summary",
        {},
        h("code", {}, oldPath === undefined ? path : `${oldPath} → ${path}`),
        labels !== "" && h("small", {}, labels),
        h("small", { class: "counts" }, `+${added} −${removed}`),
      ),
      note !== undefined && h("p", { class: "hint" }, note),
      ...hunks.map((hunk) => this.notes.hunk(path, hunk)),
    );
  }
}

function sum(files: DiffFile[], name: "added" | "removed"): number {
  return files.reduce((total, file) => total + file[name], 0);
}
