import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { runNew } from "../src/new.ts";
import { runRead } from "../src/read.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(async () => {
  f = new Fixture();
  await f.run(runNew, "web", "t");
});

afterEach(() => f.dispose());

const user = (content: unknown, extra = {}) => ({ type: "user", message: { role: "user", content }, ...extra });
const assistant = (id: string, stop: string | null, ...content: unknown[]) => ({
  type: "assistant",
  message: { id, role: "assistant", stop_reason: stop, content },
});
const text = (value: string) => ({ type: "text", text: value });
const TOOL = { type: "tool_use", name: "Bash", input: {} };
const RESULT = user([{ type: "tool_result", content: "ok" }]);

const transcript = (name: string, records: unknown[], age?: number) => f.writeTranscript("t", name, records, age);

const TURN_1 = [
  user("first"),
  assistant("m1", "tool_use", text("Let me look.")),
  assistant("m1", "tool_use", TOOL),
  RESULT,
  assistant("m2", "end_turn", { type: "thinking", thinking: "" }),
  assistant("m2", "end_turn", text("Answer 1\nwith `code`")),
];
const TURN_2 = [user("second"), assistant("m3", "end_turn", text("Answer 2"))];

test("prints the final answer, without text between tool calls", async () => {
  transcript("a", TURN_1);
  assert.equal(await f.run(runRead, "web/t"), "Answer 1\nwith `code`");
});

test("--last prints more answers, oldest first", async () => {
  transcript("a", [...TURN_1, ...TURN_2]);
  assert.equal(await f.run(runRead, "t"), "Answer 2");
  const both = "Answer 1\nwith `code`\n\n---\n\nAnswer 2";
  assert.equal(await f.run(runRead, "t", "--last", "2"), both);
  assert.equal(await f.run(runRead, "t", "--last", "9"), both);
});

test("joins the text blocks of one message", async () => {
  transcript("a", [user("q"), assistant("m1", "end_turn", text("one")), assistant("m1", "end_turn", text("two"))]);
  assert.equal(await f.run(runRead, "t"), "one\ntwo");
});

test("warns while claude works on a newer prompt", async () => {
  for (const newer of [[user("next")], [user("next"), assistant("m4", "tool_use", TOOL)], [user("next"), RESULT]]) {
    transcript("a", [...TURN_1, ...newer]);
    assert.match(await f.run(runRead, "t"), /^warning: web\/t is still working.*\nAnswer 1/);
  }
});

test("does not warn after an interrupt, a local command or a subagent record", async () => {
  const quiet = [
    user([text("[Request interrupted by user]")]),
    user("<command-name>/model</command-name>"),
    user("<bash-input>ls</bash-input>"),
    user([text("skill text")], { isMeta: true }),
    user("subagent prompt", { isSidechain: true }),
  ];
  for (const record of quiet) {
    transcript("a", [...TURN_1, record]);
    assert.equal(await f.run(runRead, "t"), "Answer 1\nwith `code`");
  }
});

test("ignores a line that claude still writes", async () => {
  appendFileSync(transcript("a", TURN_1), '{"type":"assis');
  assert.equal(await f.run(runRead, "t"), "Answer 1\nwith `code`");
});

test("uses the newest transcript and ignores those of an older task", async () => {
  transcript("old-task", TURN_1, 3600);
  await assert.rejects(f.run(runRead, "t"), /web\/t has no answer yet/);
  transcript("before-clear", TURN_1, -1);
  transcript("after-clear", TURN_2, -2);
  assert.equal(await f.run(runRead, "t"), "Answer 2");
});

test("works after claude exited, and reports missing answers and bad arguments", async () => {
  await assert.rejects(f.run(runRead, "t"), /no answer yet/);
  await assert.rejects(f.run(runRead, "t", "--last", "0"), /--last must be a positive integer/);
  transcript("a", TURN_1);
  f.sessions["orc-web"] = ["lead"];
  assert.match(await f.run(runRead, "t"), /Answer 1/);
  await assert.rejects(f.run(runRead, "lead"), /no state file/);
});
