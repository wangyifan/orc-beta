import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { runApprove } from "../src/approve.ts";
import { fieldBelowTop, isSameQuestion, parseDialog, titleOf } from "../src/dialog.ts";
import { type Activity, readState, sessionFiles, updateActivity } from "../src/state.ts";
import { Tmux } from "../src/tmux.ts";
import { withFastClock } from "./clock.ts";
import { Fixture } from "./fixture.ts";

/** Real screens of Claude Code 2.1.358, from `tmux capture-pane -e`. */
const screen = (name: string) => readFileSync(join(import.meta.dirname, "screens", `${name}.txt`), "utf8");

const TRUST = `${"─".repeat(40)}
 Trust this repository?
 │ /srv/demo

 Files here can run code without asking.

 ❯ No, exit
   Yes, I trust this repository

 enter to confirm · esc to cancel
`;
const IDLE = `${"─".repeat(40)}\n❯\u00a0\n${"─".repeat(40)}\n`;

const labels = (text: string) => parseDialog(text)?.options.map(({ label, detail }) => (detail === undefined ? label : [label, detail]));

test("reads the permission prompt of a command", () => {
  const dialog = parseDialog(screen("bash"));
  assert.equal(
    dialog?.text,
    "Bash command\nDownload example.com page and list the saved file\n\ncurl -s https://example.com -o out3.html ; ls -la out3.html | head -1\n\nDo you want to proceed?",
  );
  assert.deepEqual([dialog.cut, dialog.cursor], [false, 0]);
  assert.deepEqual(labels(screen("bash")), [
    "Yes",
    "Yes, and don’t ask again for: curl -s https://example.com -o out3.html",
    "Yes, and switch to auto mode · auto mode handles these prompts for you",
    "No",
  ]);
});

test("reads an edit with a wrapped option", () => {
  assert.match(parseDialog(screen("edit"))?.text ?? "", /1 -export const a = 1;\n1 \+export const a = 10;/);
  assert.deepEqual(labels(screen("edit")), [
    "Yes",
    "Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)",
    "No",
  ]);
});

test("joins the lines of a long option, also in the middle of a path", () => {
  const text = `${"─".repeat(54)}\n Edit file\n\n ❯ 1. Yes\n   2. Yes, and always allow access to\n      /tmp/claude-1000/s/060240263467/scratchpad/m5/r\n      eal/demo from this project\n   3. No\n\n Esc to cancel\n`;
  assert.deepEqual(labels(text), ["Yes", "Yes, and always allow access to /tmp/claude-1000/s/060240263467/scratchpad/m5/real/demo from this project", "No"]);
});

test("reads questions with descriptions, checkboxes and an option without a number", () => {
  assert.deepEqual(labels(screen("ask")), [["Small", "Choose small"], ["Large", "Choose large"], "Type something else"]);
  assert.deepEqual(labels(screen("multi")), [
    ["[ ] S", "Include size S (small)."],
    ["[ ] M", "Include size M (medium)."],
    ["[ ] L", "Include size L (large)."],
    "[ ] Type something else",
    "Next",
  ]);
  assert.deepEqual(parseDialog(screen("multi"))?.options.map(({ key, typed }) => key ?? typed), ["1", "2", "3", "4", undefined]);
  const moved = screen("multi").replace(/\x1b\[[0-9;:]*m/g, "").replace("❯ 1.", "  1.").replace("       Next", "  ❯    Next");
  assert.deepEqual([labels(moved), parseDialog(moved)?.cursor], [labels(screen("multi")), 4]);
});

test("reads the trust dialog, and the id does not depend on the cursor", () => {
  const moved = TRUST.replace("❯ No", "  No").replace("  Yes", "❯ Yes");
  assert.deepEqual([labels(TRUST), labels(moved)], [["No, exit", "Yes, I trust this repository"], ["No, exit", "Yes, I trust this repository"]]);
  assert.deepEqual([parseDialog(TRUST)?.cursor, parseDialog(moved)?.cursor], [0, 1]);
  assert.equal(parseDialog(TRUST)?.id, parseDialog(moved)?.id);
  assert.notEqual(parseDialog(TRUST)?.id, parseDialog(TRUST.replace("/srv/demo", "/srv/other"))?.id);
});

test("the text of a dialog has no codes of a link", () => {
  assert.equal(
    parseDialog(screen("trust"))?.text,
    "Trust this folder?\n\n/home/dev/.orc/api\n\nFiles here can run code without asking. Learn more",
  );
});

test("removes the indent that all lines have, and keeps the rest of it", () => {
  assert.equal(parseDialog(screen("ask"))?.text, "Ask · Size\n\nWhich size?");
  const code = `${"─".repeat(40)}\n  Ask · Code\n\n  Which one?\n    if (a) {\n      b();\n    }\n  ❯ 1. This\n    2. Other\n\n  esc to cancel\n`;
  assert.equal(parseDialog(code)?.text, "Ask · Code\n\nWhich one?\n  if (a) {\n    b();\n  }");
  const uneven = `${"─".repeat(40)}\nTitle\n  More\n\n ❯ 1. Yes\n\n esc to cancel\n`;
  assert.equal(parseDialog(uneven)?.text, "Title\n  More");
});

test("the id is the same as before the change of the indent, so an open page can still answer", () => {
  // From the code of d600b1b. A plan is not here: its id did not depend on the plan, so all plans had the same one.
  const ids = { ask: "eb706f3a28d9", bash: "7cf6925a97d1", edit: "66f90df87eb9", multi: "48415c762208", trust: "0a9058d33ff5" };
  for (const [name, id] of Object.entries(ids)) assert.equal(parseDialog(screen(name))?.id, id, name);
});

const plainText = (name: string) => screen(name).replace(/\x1b\[[0-9;:]*m/g, "");

/** The text before the command, the change or the plan, then that part, and the text after it. */
function parts(text: string): (string | undefined)[] | undefined {
  const { text: all = "", code } = parseDialog(text) ?? {};
  return code && [all.slice(0, code[0]), all.slice(...code), all.slice(code[1])];
}

test("finds the command or the change that the user approves", () => {
  assert.deepEqual(parts(screen("bash")), [
    "Bash command\nDownload example.com page and list the saved file\n\n",
    "curl -s https://example.com -o out3.html ; ls -la out3.html | head -1",
    "\n\nDo you want to proceed?",
  ]);
  const change = "lib.ts\n\n1 -export const a = 1;\n1 +export const a = 10;";
  const question = "\n\nDo you want to make this edit to lib.ts?";
  assert.deepEqual(parts(screen("edit")), ["Edit file\n", `${change}\n2  export const b = 20;\n3  export const c = 30;`, question]);
  assert.deepEqual(parts(screen("amend")), ["Edit file\n", change, question]);
});

test("shows one plain text for each layout without a frame", () => {
  const names = readdirSync(join(import.meta.dirname, "screens")).map((file) => file.replace(".txt", ""));
  const framed = names.filter((name) => parseDialog(screen(name))?.code);
  assert.deepEqual(framed.sort(), ["amend", "bash", "edit", "plan", "plan-field", "plan-long", "plan-short"]);
});

const DASHES = "╌".repeat(40);
const framed = (...lines: string[]) => `${"─".repeat(40)}\n Bash command\n${lines.join("\n")}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n esc to cancel\n`;

test("a command with empty lines, rules and dashes stays whole", () => {
  const command = [" cat <<'E'", "", ` ${DASHES}`, ` ${"─".repeat(40)}`, "   Do you want to proceed?", " E"];
  assert.equal(parts(framed(DASHES, ...command, DASHES))?.[1], command.map((line) => line.slice(1)).join("\n"));
});

test("does not split the text if the frame is not clear", () => {
  for (const lines of [[" ls"], [DASHES, " ls"], [DASHES, DASHES], [DASHES, " ls", DASHES, " rm a", DASHES]]) {
    const dialog = parseDialog(framed(...lines));
    assert.equal(dialog?.code, undefined);
    for (const line of lines) if (line !== DASHES) assert.ok(dialog?.text.includes(line.trim()));
  }
});

test("a command that is higher than the screen starts at the top", () => {
  assert.deepEqual(parts(framed(DASHES, " one", " two", DASHES).split("\n").slice(3).join("\n")), ["", "one\ntwo", "\n\nDo you want to proceed?"]);
});

const QUESTION = "\n\nWould you like to proceed?";

test("reads a plan with its title and its question", () => {
  const head = "Ready to code?\nHere is Claude's plan:\n\n";
  assert.deepEqual(parts(screen("plan-short")), [
    head,
    'Trim the postal code\n\nThe CSV import refuses " 10115 ". The form at checkout already removes the spaces.\n\n' +
      "1. Call trimAll in src/import/rows.ts, before validateAddress.\n2. Add a test with spaces around the postal code.\n3. Run npm test -- import.",
    QUESTION,
  ]);
  assert.equal(parts(screen("plan"))?.[0], head);
  const { cut, plan, options } = parseDialog(screen("plan-short")) ?? {};
  assert.deepEqual([cut, options?.length], [false, 3]);
  assert.deepEqual(plan, { file: "nifty-swinging-scone-of-7f1b53c3-4205-4a7b-b7a6-bae273785ba8.md", question: "Would you like to proceed?" });
  assert.notEqual(parseDialog(screen("plan"))?.id, parseDialog(screen("plan-short"))?.id);
  assert.equal(parseDialog(screen("bash"))?.plan, undefined);
});

test("a plan that is higher than the screen has its end, also with rules and dashes in it", () => {
  const [head, plan = "", question] = parts(screen("plan-long")) ?? [];
  assert.deepEqual([head, question, parseDialog(screen("plan-long"))?.cut], ["", QUESTION, true]);
  assert.ok(plan.startsWith("4. Start the job each night\n") && plan.endsWith("so step 2 is only needed after that."));
  assert.ok(plan.includes(`nightly index\n${"─".repeat(40)}\nproducts    40000\npages       80\n${"╌".repeat(40)}\nswitched`));
});

test("a text field with a text is the same option as an empty one, and the id stays", () => {
  const plan = parseDialog(screen("plan-field"))!;
  assert.equal(plan.typed, "line one\nline two\n\nline four");
  assert.deepEqual([plan.inField, plan.cursor], [true, 2]);
  assert.deepEqual(plan.options.at(-1), { key: "3", label: "Tell Claude what to change", detail: "shift+tab to approve with this feedback", typed: true });
  const empty = parseDialog(screen("plan-field").replace("line one", "\x1b[2mTell Claude what to change").replace(/\n +line two\n\n +line four/, ""))!;
  assert.deepEqual([empty.typed, empty.id, empty.options.length], [undefined, plan.id, 3]);
  // A plan shows its text also without the cursor.
  const left = parseDialog(plainText("plan-field").replace("❯ 3.", "  3.").replace("  1. Yes", "❯ 1. Yes"))!;
  assert.deepEqual([left.typed, left.id, left.inField, left.cursor], [plan.typed, plan.id, false, 0]);

  const one = parseDialog(screen("ask-field"))!;
  assert.deepEqual([one.typed, one.inField, one.options.map(({ label }) => label)], ["typed\nsize", true, ["Small", "Large", "Type something else"]]);
  const several = parseDialog(screen("multi-field"))!;
  assert.deepEqual([several.typed, several.options.map(({ label }) => label)], ["typed\nextra", ["[ ] Nuts", "[ ] Milk", "[✔] Type something else", "Next"]]);
  assert.deepEqual([parseDialog(screen("ask"))?.typed, parseDialog(screen("plan-short"))?.inField], [undefined, false]);
});

test("the text of a field can look like options", () => {
  const dialog = parseDialog(plainText("plan-field").replace("line two", "1. Yes").replace("line four", "2. No"))!;
  assert.deepEqual([dialog.typed, dialog.options.length], ["line one\n1. Yes\n\n2. No", 3]);
});

test("another placeholder of a new version is no text", () => {
  const dialog = parseDialog(screen("plan-field").replace("line one", "\x1b[2mSay what to change").replace(/\n +line two\n\n +line four/, ""))!;
  assert.deepEqual([dialog.typed, dialog.options.at(-1)?.label], [undefined, "Tell Claude what to change"]);
});

test("reads the end of a field that is higher than the screen", () => {
  assert.equal(parseDialog(screen("plan-field-high")), undefined);
  const lines = fieldBelowTop(screen("plan-field-high"))?.split("\n").map((line) => line.trim());
  assert.deepEqual([lines?.length, lines?.[0], lines?.at(-1)], [45, "line 035 of the feedback", "line 079 of the feedback"]);
  for (const name of ["plan-field", "ask-field", "bash", "transcript", "shell"]) assert.equal(fieldBelowTop(screen(name)), undefined, name);
  assert.equal(fieldBelowTop(IDLE), undefined);
});

test("a question stays the same if its start leaves the screen, and another one does not", () => {
  const long = parseDialog(screen("plan-long"))!;
  const lower = parseDialog(screen("plan-long").split("\n").slice(-30).join("\n"))!;
  assert.deepEqual([isSameQuestion(long, lower), isSameQuestion(lower, long), long.id === lower.id], [true, true, false]);
  assert.equal(isSameQuestion(long, parseDialog(screen("plan-short"))!), false);
  assert.equal(isSameQuestion(parseDialog(screen("ask-field"))!, parseDialog(screen("multi-field"))!), false);
});

test("in each low window, a plan is never shown as complete", () => {
  const lines = screen("plan-long").replace(/\n$/, "").split("\n");
  for (let height = 11; height < lines.length; height++) {
    const dialog = parseDialog(lines.slice(-height).join("\n"));
    assert.deepEqual([dialog?.cut, dialog?.plan?.question, dialog?.options.length], [true, "Would you like to proceed?", 3], `height ${height}`);
  }
});

test("the title of a dialog is not a line of its command or plan", () => {
  const titles = ["bash", "edit", "ask", "plan-short", "plan-long"].map((name) => titleOf(parseDialog(screen(name))!));
  assert.deepEqual(titles, ["Bash command", "Edit file", "Ask · Size", "Ready to code?", "Would you like to proceed?"]);
});

test("says that the start of a high dialog is missing", () => {
  assert.equal(parseDialog(screen("edit").replace(/^.*─{10}.*\n/gm, ""))?.cut, true);
});

test("an input box is not a dialog, also below a list of Claude", () => {
  assert.equal(parseDialog(`  ❯ 1. x\n${IDLE}`), undefined);
  assert.equal(parseDialog("Claude writes\n  1. a\n"), undefined);
});

// The tests below cover the command.
let f: Fixture;
/** What the terminal shows, and what each key changes. */
let shown: string;
let keys: string[];
let onKey: (key: string) => void;

beforeEach(async () => {
  f = new Fixture();
  await f.startWorker();
  [shown, keys] = [screen("bash"), []];
  onKey = () => (shown = IDLE);
  f.tui = {
    tmux: new Tmux(async ([, , ...args]) => {
      const at = args.indexOf("send-keys");
      for (const key of at < 0 ? [] : args.slice(at + 3)) {
        keys.push(key);
        onKey(key);
      }
      return { code: 0, stdout: args[0] === "capture-pane" ? shown : "", stderr: "" };
    }),
  };
  is({ status: "waiting", reason: "permission", message: "Bash: curl" });
});

afterEach(() => f.dispose());

const file = () => sessionFiles(f.home, "web", "t").state;
const is = (activity: Activity) => updateActivity(file(), activity);
const approve = (...args: string[]) => withFastClock(() => f.run(runApprove, "t", ...args));

test("without a choice, prints the dialog and presses no key", async () => {
  assert.match(await approve(), /^Bash command\n.*Do you want to proceed\?\n\n1\. Yes\n2\. Yes, and don’t.*\n4\. No$/s);
  assert.deepEqual(keys, []);
});

test("the words and the numbers select an option, and the status changes at once", async () => {
  for (const [choice, key] of [["allow", "1"], ["always", "2"], ["deny", "4"], ["3", "3"], ["cancel", "Escape"]] as const) {
    [shown, keys] = [screen("bash"), []];
    is({ status: "waiting", reason: "permission", message: "Bash: curl" });
    assert.equal(await approve(choice), "answered web/t");
    assert.deepEqual([keys, readState(file()).status], [[key], "working"]);
  }
});

test("does not change a status that a hook wrote in the meantime", async () => {
  onKey = () => {
    shown = IDLE;
    is({ status: "waiting", reason: "idle" });
  };
  await approve("deny");
  assert.equal(readState(file()).reason, "idle");
});

test("does not answer a dialog that the user has not seen", async () => {
  const { id = "" } = parseDialog(shown) ?? {};
  shown = screen("edit");
  await assert.rejects(approve("allow", "--dialog", id), /shows another dialog now, so orc did not answer it/);
  assert.deepEqual(keys, []);
  assert.equal(await approve("allow", "--dialog", parseDialog(shown)?.id ?? ""), "answered web/t");
});

test("moves the cursor to an option without a number, and presses Enter only there", async () => {
  shown = TRUST;
  const moved = TRUST.replace("❯ No", "  No").replace("  Yes", "❯ Yes");
  onKey = (key) => (shown = key === "Enter" ? IDLE : moved);
  await approve("2");
  assert.deepEqual(keys, ["Down", "Enter"]);
  [shown, keys] = [TRUST, []];
  onKey = () => (shown = IDLE);
  await assert.rejects(approve("2"), /did not reach the option, so orc did not answer/);
  assert.deepEqual(keys, ["Down"]);
});

test("reports a dialog that follows, and keeps the status", async () => {
  onKey = () => (shown = screen("edit"));
  assert.equal(await approve("allow"), "answered web/t, which now shows another dialog");
  assert.equal(readState(file()).reason, "permission");
});

test("rejects unknown choices, a text field, no dialog and agents", async () => {
  await assert.rejects(approve("maybe"), /has no option "maybe"\. It has:\n {2}1\. Yes\n/);
  await assert.rejects(approve("9"), /has no option "9"/);
  shown = screen("ask");
  await assert.rejects(approve("allow"), /has no option "allow"/);
  await assert.rejects(approve("3"), /this option needs a text: orc approve <session> 3 "<text>"/);
  await assert.rejects(approve("1", "x"), /option 1 takes no text/);
  await assert.rejects(approve("cancel", "x"), /"cancel" takes no text/);
  for (const text of [" ", "\n"]) await assert.rejects(approve("3", text), /the text is empty/);
  await assert.rejects(approve("3", "a\x1b[201~b"), /control characters/);
  shown = IDLE;
  await assert.rejects(approve("1"), /shows no dialog that orc can read/);
  assert.deepEqual(keys, []);
  f.callerDomain = "web";
  await assert.rejects(approve("1"), /only the user can answer a dialog/);
  await assert.rejects(approve("3", "x"), /only the user can answer a dialog/);
});
