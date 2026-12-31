import type { DialogView, SessionView } from "../web/api.ts";
import { AnswerField } from "./answer.ts";
import { act, button } from "./client.ts";
import { h } from "./dom.ts";
import { markdown } from "./markdown.ts";
import { withMore } from "./scroller.ts";

export type Question = Pick<SessionView, "id" | "dialog" | "reason" | "changed">;

/** The text field of the question of each session. */
const fields = new Map<string, AnswerField>();

/** Call this before the page shows the question of a session. A field for another question gives its text back. */
export function endOldField(session: string, isAsking: boolean, dialog: DialogView | undefined): void {
  const field = fields.get(session);
  // For a moment, orc can be unable to read the question, for example while a long text is in its field.
  if (!field || (isAsking && (dialog === undefined || dialog.topic === field.topic))) return;
  fields.delete(session);
  field.end();
}

/**
 * The question of a session with a button for each option. All of them look the same: the page recommends no answer.
 * `keep` gets the text of an own answer that the user did not send before the question went away.
 */
export function dialogPanel({ id, dialog, reason, changed }: Question, keep: (text: string) => void): HTMLElement {
  const terminal = h("a", { href: `#/s/${id}/terminal` }, "Open the terminal");
  // A new version of Claude Code can change the layout.
  if (!dialog) return h("div", { class: "question" }, h("p", {}, "orc cannot read what this session shows. ", terminal));

  const answer = (choice: string) => () => act("approve", { session: id, choice, dialog: dialog.id }, true);
  let field: AnswerField | undefined;
  const options = dialog.options.map(({ label, detail, typed }, i) => {
    if (typed) {
      field = fields.get(id) ?? new AnswerField(id, dialog.topic, label.replace(/^\[.\] /, ""), keep);
      fields.set(id, field);
      field.connect(dialog.id, String(i + 1));
      return field.opener;
    }
    const element = button(label, answer(String(i + 1)));
    if (detail !== undefined) element.append(h("small", {}, ` ${detail}`));
    return element;
  });
  // Not if Claude Code itself asks, without a hook: there, Escape can end the session.
  if (reason === "input" && changed !== undefined) options.push(button("Cancel the question", answer("cancel")));
  const list = withMore(h("div", { class: "options" }, ...options), "More answers");
  const own = field;
  if (own) {
    own.onToggle = () => ([list.hidden, own.element.hidden] = [own.isOpen, !own.isOpen]);
    own.onToggle();
  }
  const panel = h(
    "div",
    { class: "question" },
    dialog.cut && h("p", {}, "The start of this question does not fit on its screen. ", terminal),
    ...textParts(dialog),
    list,
    own?.element,
  );
  // In a very low window, the text and the answers do not fit even with their smallest height.
  return withMore(panel, "More");
}

/** The full text of a question. A command, a change or a plan has its own block, because it is what the user approves. */
function textParts({ text, code, isMarkdown }: DialogView): HTMLElement[] {
  if (!code) return [withMore(h("pre", { tabIndex: 0 }, text), "More text")];
  const [start, end] = code;
  // The parts have all of the text. Only the empty lines between them go away.
  const around = (part: string) => (part.trim() === "" ? [] : [h("p", { class: "around" }, part.replace(/^\n+|\n+$/g, ""))]);
  const approved = text.slice(start, end);
  const block = isMarkdown
    ? h("div", { class: "approved plan", tabIndex: 0 }, markdown(approved))
    : h("pre", { class: "approved", tabIndex: 0 }, approved);
  return [...around(text.slice(0, start)), withMore(block, "More text"), ...around(text.slice(end))];
}
