import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { runApprove } from "../src/approve.ts";
import { type Dialog, parseDialog } from "../src/dialog.ts";
import { runNew } from "../src/new.ts";
import { withPlan } from "../src/plan.ts";
import { readPresent } from "../src/present.ts";
import { findSession } from "../src/sessions.ts";
import { readState, sessionFiles, updateActivity } from "../src/state.ts";
import { Tmux } from "../src/tmux.ts";
import { Fixture } from "./fixture.ts";

const screen = (name: string) => readFileSync(join(import.meta.dirname, "screens", `${name}.txt`), "utf8");
const LONG = parseDialog(screen("plan-long"))!;
const PLAN = "# Move the search index\n\n1. **Write** `buildIndex`.\n\n---\n\n2. Start it at night.";

let f: Fixture;
/** The file of the plan. The screen has its name. */
let file: string;

beforeEach(async () => {
  f = new Fixture();
  await f.run(runNew, "web", "t");
  file = join(f.root, LONG.plan!.file);
  writeFileSync(file, PLAN);
});

afterEach(() => f.dispose());

const prompt = (content: unknown = "[orc] Plan it") => ({ type: "user", message: { content } });
const call = (id: string, plan = PLAN, name = "ExitPlanMode") => ({
  type: "assistant",
  message: { id: `m${id}`, content: [{ type: "tool_use", id, name, input: { plan, planFilePath: file } }] },
});
const result = (id: string) => prompt([{ type: "tool_result", tool_use_id: id, content: "no", is_error: true }]);
const read = (records: unknown[], dialog: Dialog = LONG) => {
  f.writeTranscript("t", "a", records);
  return withPlan(f.env, readState(sessionFiles(f.home, "web", "t").state), dialog);
};

test("a long plan comes from the transcript, with a title and the question", () => {
  const dialog = read([prompt(), call("1"), { type: "mode" }]);
  assert.equal(dialog.text, `Here is Claude's plan:\n\n${PLAN}\n\nWould you like to proceed?`);
  assert.deepEqual([dialog.text.slice(...dialog.code!), dialog.isMarkdown, dialog.cut], [PLAN, true, false]);
  assert.deepEqual(dialog.options, LONG.options);
});

test("a short plan keeps the title and the id of the screen", () => {
  const short = parseDialog(screen("plan-short"))!;
  file = join(f.root, short.plan!.file);
  writeFileSync(file, `${PLAN}\n`);
  const dialog = read([prompt(), call("1")], short);
  assert.deepEqual([dialog.text.split("\n\n")[0], dialog.id, dialog.isMarkdown], ["Ready to code?\nHere is Claude's plan:", short.id, true]);
});

test("a new version of a long plan is another dialog, also if the screen looks the same", () => {
  const first = read([prompt(), call("1")]);
  const next = `${PLAN}\n\nMore.`;
  writeFileSync(file, next);
  const second = read([prompt(), call("1"), result("1"), call("2", next)]);
  assert.ok(second.text.includes("More."));
  assert.equal(new Set([LONG.id, first.id, second.id]).size, 3);
});

test("in case of doubt, the dialog stays as the screen shows it", () => {
  const cases: Record<string, unknown[]> = {
    "the call is not in the transcript yet": [prompt()],
    "the call has a result, so the plan is an older one": [prompt(), call("1"), result("1")],
    "a crash left the call without a result": [prompt(), call("1"), prompt("[orc] Go on")],
    "an interrupt": [prompt(), call("1"), prompt([{ type: "text", text: "[Request interrupted by user]" }])],
    "the call of a subagent": [prompt(), { ...call("1"), isSidechain: true }],
    "another tool": [prompt(), call("1", PLAN, "Write")],
    "the user changed the plan with Ctrl+G": [prompt(), call("1", "# Old")],
    "no plan": [prompt(), call("1", "")],
  };
  for (const [name, records] of Object.entries(cases)) assert.equal(read(records), LONG, name);
  assert.equal(read([prompt(), call("1")], { ...LONG, plan: { ...LONG.plan!, file: "…other-plan.md" } }).cut, true);
  assert.equal(read([prompt(), call("1")], { ...LONG, plan: { ...LONG.plan!, file: "a.md" } }).cut, true);
  rmSync(file);
  assert.equal(read([prompt(), call("1")]), LONG);
});

test("a call at the end of a long transcript counts, and other calls at the same time do not matter", () => {
  const old = Array.from({ length: 30 }, () => ({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(100_000) }] } }));
  const other = { type: "assistant", message: { id: "m1", content: [{ type: "tool_use", id: "2", name: "Read", input: {} }] } };
  assert.equal(read([prompt(), ...old, call("1"), other, result("2")]).cut, false);
  assert.equal(read([prompt(), call("1"), ...old]), LONG);
});

test("the status and orc approve show the full plan, and an answer to an older version does nothing", async () => {
  const keys: string[] = [];
  let shown = screen("plan-long");
  f.tui = {
    tmux: new Tmux(async ([, , ...args]) => {
      if (args.includes("send-keys")) {
        keys.push(args.at(-1)!);
        shown = "";
      }
      return { code: 0, stdout: args[0] === "capture-pane" ? shown : "", stderr: "" };
    }),
  };
  updateActivity(sessionFiles(f.home, "web", "t").state, { status: "waiting", reason: "permission", message: "ExitPlanMode" });
  read([prompt(), result("1")]);
  assert.match(await f.run(runApprove, "t"), /^\(The start of this plan does not fit on its screen\.\)\n\n4\. Start the job/);
  read([prompt(), call("1")]);
  assert.ok((await f.run(runApprove, "t")).startsWith(`Here is Claude's plan:\n\n${PLAN}\n\nWould you like to proceed?\n\n1. Yes, and use auto mode\n`));
  const context = { config: f.config, tmux: f.tmux, env: f.env, print: () => {}, warn: () => {} };
  const { dialog } = await readPresent(context, await findSession(context, ["t"]));
  assert.equal(dialog?.text.includes(PLAN), true);
  await assert.rejects(f.run(runApprove, "t", "2", "--dialog", LONG.id), /shows another dialog now/);
  assert.deepEqual(keys, []);
  assert.equal(await f.run(runApprove, "t", "2", "--dialog", dialog!.id), "answered web/t");
  assert.deepEqual(keys, ["2"]);
});
