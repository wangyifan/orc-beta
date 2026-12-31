import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { runRead } from "../src/read.ts";
import { runSend, sendText } from "../src/send.ts";
import { withFastClock } from "./clock.ts";
import { FakeTui } from "./fake-tui.ts";
import { Fixture } from "./fixture.ts";

let tui: FakeTui;
const send = (text: string) => sendText(tui.tmux, "web", "t", text, 150);
const fast = (name: string, run: () => Promise<void>) => test(name, () => withFastClock(run));

beforeEach(() => {
  tui = new FakeTui();
});

test("pastes the text as one bracketed paste, then presses Enter", async () => {
  await send("one\ntwo");
  assert.deepEqual(tui.log, [
    "load-buffer -b orc-t -",
    "paste-buffer -p -d -b orc-t -t =t:",
    "copy-mode -q -t =t: ; send-keys -t =t: Enter",
  ]);
});

fast("waits until the input box appears", async () => {
  tui.box = undefined;
  setTimeout(() => (tui.box = ""), 50);
  await send("hi");
  assert.equal(tui.log.length, 3);
});

fast("sends nothing at a dialog or over a draft", async () => {
  tui.box = undefined;
  await assert.rejects(send("hi"), /web\/t shows no input box, so it probably waits at a dialog/);
  tui.box = "half a thought";
  await assert.rejects(send("hi"), /already has text: "half a thought"/);
  assert.deepEqual(tui.log, []);
});

fast("does not press Enter if the paste does not appear", async () => {
  tui.takesPaste = false;
  await assert.rejects(send("hi"), /did not take the text, so orc did not press Enter/);
  assert.ok(!tui.log.some((line) => line.includes("Enter")));
});

fast("reports an Enter that did not send the text", async () => {
  tui.takesEnter = false;
  await assert.rejects(send("hi"), /Enter did not send it/);
});

test("a dialog right after Enter is not an error", async () => {
  const original = tui.tmux.pressKeys.bind(tui.tmux);
  tui.tmux.pressKeys = async (domain, session, keys) => {
    await original(domain, session, keys);
    tui.box = undefined;
  };
  await send("hi");
});

// The tests below cover the command around sendText.
let f: Fixture;

beforeEach(async () => {
  f = new Fixture();
  await f.startWorker();
});

afterEach(() => f.dispose());

const file = (text: string) => {
  writeFileSync(join(f.root, "text.md"), text);
  return `@${join(f.root, "text.md")}`;
};

const PROMPT = { type: "user", message: { content: "q" } };
const ANSWER = { type: "assistant", message: { id: "m", stop_reason: "end_turn", content: [{ type: "text", text: "old" }] } };

fast("orc read directly after orc send does not pass off the old answer as new", async () => {
  f.tui = tui;
  f.writeTranscript("t", "a", [PROMPT, ANSWER]);
  // Claude Code writes the prompt to the transcript some time after Enter.
  setTimeout(() => f.writeTranscript("t", "a", [PROMPT, ANSWER, PROMPT]), 150);
  await f.run(runSend, "t", "next");
  assert.match(await f.run(runRead, "t"), /^warning: web\/t is still working/);
});

test("orc send takes text or a file", async () => {
  f.tui = tui;
  f.writeTranscript("t", "a", [PROMPT]);
  assert.equal(await f.run(runSend, "web/t", "- a `b` \"c\" $HOME"), "sent to web/t");
  assert.match(await f.run(runSend, "t", file("a\r\n\tb\n\n")), /^warning: .*tabs.*\nsent to web\/t$/);
  assert.deepEqual(f.pasted, ["[from: user] - a `b` \"c\" $HOME", "[from: user] a\n\tb"]);
});

test("orc send rejects bad input", async () => {
  f.tui = tui;
  const cases: [string[], RegExp][] = [
    [["t"], /expected <session> and <text\|@file>/],
    [["t", "two", "words"], /put the text in quotes/],
    [["t", " \n"], /text is empty/],
    [["t", "!rm -rf x"], /shell mode/],
    [["t", file("a\x1b[201~\rb")], /control characters/],
    [["t", "@/nonexistent"], /cannot read the text: ENOENT/],
    [["x", "hi"], /no session "x"/],
  ];
  for (const [args, message] of cases) await assert.rejects(f.run(runSend, ...args), message);
  f.sessions["orc-web"] = [];
  await assert.rejects(f.run(runSend, "t", "hi"), /web\/t has exited/);
  assert.deepEqual(f.pasted, []);
});
