import assert from "node:assert/strict";
import { test } from "node:test";
import { afterApproval, pickFile, sizeOf, stepsOf, wholeText, whyNotApprove } from "../src/browser/draft.ts";
import { noteKey } from "../src/browser/review.ts";
import type { ConfigDraftView, ConfigFileView, DomainView, SessionView } from "../src/web/api.ts";
import { splitHidden, visible } from "../src/web/shared.ts";

const domain = (name: string, lead: Partial<SessionView> = {}): DomainView => ({
  ...{ name, maxWorkers: 1, mail: 0, workers: [] },
  lead: { id: `${name}/lead`, name: "lead", role: "lead", status: "done", user: false, held: 0, ...lead },
});
const file = (path: string): ConfigFileView => ({ path, status: "changed", added: 2, removed: 1, uncommitted: false, hunks: [] });
const draft = (view: Partial<ConfigDraftView> = {}): ConfigDraftView => ({ id: "1", message: "m", files: [file("config.yaml")], problems: [], conflicts: [], ...view });

test("a lead can restart only between two turns, and the steps that are possible come first", () => {
  const domains = [
    domain("a", { status: "working" }),
    domain("b", { status: "waiting", reason: "permission" }),
    domain("c", { status: "waiting", reason: "error" }),
    domain("d", { backgroundTasks: 2 }),
    domain("e", { status: "exited" }),
    domain("f", { status: "starting" }),
  ];
  const steps = stepsOf({ restartLeads: ["a", "b", "c", "d", "e", "f"], startLeads: ["g"], restartWeb: "restart it" }, domains);
  assert.deepEqual(
    steps.map((step) => (step.kind === "web" ? step.command : [step.domain, step.action, step.text, step.off])),
    [
      ["c", "restart", "needs a restart", undefined],
      ["d", "restart", "needs a restart, which ends its 2 background tasks", undefined],
      ["e", "start", "does not run", undefined],
      ["g", "start", "is new", undefined],
      ["a", "restart", "needs a restart", "is in a turn"],
      ["b", "restart", "needs a restart", "has a question for you"],
      ["f", "restart", "needs a restart", "is in a turn"],
      "restart it",
    ],
  );
  assert.deepEqual(stepsOf({ restartLeads: [], startLeads: [] }, domains), []);
});

test("the steps have the display names, and the ids for the commands", () => {
  const domains = [{ ...domain("a"), displayName: "Shop AI" }, domain("b"), { ...domain("c", { status: "exited" }), displayName: "网站" }];
  const effects = { restartLeads: ["a", "b", "c"], startLeads: ["d"] };
  const steps = stepsOf(effects, domains).map((step) => step.kind === "lead" && [step.domain, step.label]);
  assert.deepEqual(steps, [["a", "Shop AI"], ["b", "b"], ["c", "网站"], ["d", "d"]]);
  assert.equal(afterApproval(effects, domains), "After the approval: start d, restart Shop AI, b, 网站.");
});

test("the page says why the user cannot approve a draft", () => {
  assert.equal(whyNotApprove(draft()), undefined);
  assert.equal(whyNotApprove(draft({ problems: ["x"], conflicts: ["y"] })), "the draft has 1 problem");
  assert.equal(whyNotApprove(draft({ conflicts: ["x", "y"] })), "somebody else has changed 2 live files");
  assert.equal(whyNotApprove(draft({ files: [] })), "the draft has no change");
});

test("the open file stays open in a new version, as long as the draft changes it", () => {
  const files = [file("config.yaml"), file("personas/web.md")];
  assert.equal(pickFile(files, undefined)?.path, "config.yaml");
  assert.equal(pickFile(files, "personas/web.md")?.path, "personas/web.md");
  assert.equal(pickFile(files, "personas/shop.md")?.path, "config.yaml");
  assert.equal(pickFile([], "personas/web.md"), undefined);
});

test("a note on a line of the full text is the same as in the diff", () => {
  const { lines } = wholeText("a\n\nb\n");
  assert.deepEqual(lines.map(({ line, text }) => [line, text]), [[1, "a"], [2, ""], [3, "b"]]);
  assert.equal(noteKey("f", lines[2]!), noteKey("f", { kind: "added", line: 3, text: "b" }));
  assert.deepEqual(wholeText("").lines, []);
});

test("the page has the size of a change, and what comes after the approval", () => {
  assert.equal(sizeOf(file("a")), "+2 −1");
  assert.equal(sizeOf({ ...file("a"), status: "deleted" }), "deleted, +2 −1");
  assert.equal(afterApproval({ restartLeads: ["a", "b"], startLeads: ["c"], restartWeb: "x" }, []), "After the approval: start c, restart a, b, restart orc web.");
  assert.equal(afterApproval({ restartLeads: [], startLeads: [] }, []), "The change works at once after the approval.");
});

test("a hidden character is visible, and all other text stays", () => {
  const plain = "\tgoal: 修复 “ü” é — 🐳 \\u{200b}";
  assert.equal(visible(plain), plain);
  // An escape, a zero width space, a change of the direction, a tag, a variation selector, a line separator and a filler.
  assert.equal(visible("\u001b[2K\u200b\u202e\u{e0041}\ufe0f\u2028\u3164\r"), "\\u{1b}[2K\\u{200b}\\u{202e}\\u{e0041}\\u{fe0f}\\u{2028}\\u{3164}\\u{d}");
  assert.deepEqual(splitHidden("a\u200bb"), [
    { text: "a", isHidden: false },
    { text: "\\u{200b}", isHidden: true },
    { text: "b", isHidden: false },
  ]);
  assert.deepEqual(splitHidden(""), []);
});
