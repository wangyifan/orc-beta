import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { ChatReader } from "../src/chat.ts";
import { runHook } from "../src/hook.ts";
import { runLead } from "../src/lead.ts";
import { runNew } from "../src/new.ts";
import { runRead } from "../src/read.ts";
import { runResume } from "../src/resume.ts";
import { runRm } from "../src/sessions.ts";
import { readState, sessionFiles, updateActivity } from "../src/state.ts";
import { hasGoneOn, isWorking, linesFromEnd, presentPlace, readSession } from "../src/transcript.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(() => {
  f = new Fixture();
});

afterEach(() => f.dispose());

const [OLD, PRESENT, NEXT] = [randomUUID(), randomUUID(), randomUUID()];
/** Seconds. The time of a file that a program set later than its last record. */
const TOUCHED = -5;
const lead = () => join(f.home, "web");
const at = (age: number) => new Date(Date.now() - age * 1000).toISOString();
const turn = (text: string, age: number) => [
  { type: "user", timestamp: at(age), message: { content: `ask ${text}` } },
  { type: "assistant", timestamp: at(age), message: { id: text, stop_reason: "end_turn", content: [{ type: "text", text }] } },
  // Claude Code ends each turn with records without a time.
  { type: "mode" },
];
const continuedIn = (id: string, age: number) => ({ type: "continued-in", timestamp: at(age), continuedInSessionId: id });
const options = () => f.calls.findLast(({ args }) => args.includes("new-session"))?.args.join(" ") ?? "";
const hook = (session: string, event: string, path: string, extra = {}) =>
  runHook(event, () => JSON.stringify({ session_id: basename(path, ".jsonl"), transcript_path: path, ...extra }), {
    ...f.env,
    ...{ ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: session },
  });
const chat = (session: string) => {
  const rows = new ChatReader(10).read(f.env, readState(sessionFiles(f.home, "web", session).state), "")?.rows ?? [];
  return rows.flatMap((row) => (row.kind === "answer" ? [row.text] : []));
};
const restart = async () => {
  f.sessions["orc-web"] = [];
  await f.run(runLead, "start", "web");
  return options();
};

test("a later file time does not make an old conversation the present one", async () => {
  await f.run(runLead, "start", "web");
  f.writeTranscriptOf(lead(), PRESENT, turn("present", 60), 60);
  f.writeTranscriptOf(lead(), OLD, turn("old", 3600), TOUCHED);
  assert.deepEqual(chat("lead"), ["present"]);
  assert.equal(await f.run(runRead, "web/lead"), "present");
  assert.ok((await restart()).includes(`--resume ${PRESENT} --system-prompt-snapshot off --settings`));
});

test("a conversation that goes on in another transcript is not the present one", async () => {
  await f.run(runLead, "start", "web");
  const old = f.writeTranscriptOf(lead(), OLD, [...turn("old", 60), continuedIn(PRESENT, 50), { type: "mode" }], TOUCHED);
  // Claude Code writes the new transcript with the first turn.
  assert.deepEqual(chat("lead"), ["old"]);
  f.writeTranscriptOf(lead(), PRESENT, turn("present", 60), 60);
  assert.deepEqual(chat("lead"), ["present"]);
  // The hooks did not run for the new one.
  hook("lead", "SessionStart", old, { source: "startup" });
  assert.deepEqual(chat("lead"), ["present"]);
  // The user went back to the old one.
  f.writeTranscriptOf(lead(), OLD, [...turn("old", 60), continuedIn(PRESENT, 50), ...turn("again", 10)]);
  assert.deepEqual(chat("lead"), ["old", "again"]);
});

test("finds the last message in front of a large record", async () => {
  await f.run(runLead, "start", "web");
  f.writeTranscriptOf(lead(), PRESENT, [...turn("present", 60), { type: "attachment", text: "x".repeat(300_000) }], 60);
  f.writeTranscriptOf(lead(), OLD, turn("old", 3600), TOUCHED);
  assert.deepEqual(chat("lead"), ["present"]);
});

test("the hook names the present conversation, also after /resume and /clear", async () => {
  await f.run(runLead, "start", "web");
  const present = f.writeTranscriptOf(lead(), PRESENT, turn("present", 60), 60);
  const old = f.writeTranscriptOf(lead(), OLD, turn("old", 3600), 3600);
  hook("lead", "SessionStart", present, { source: "startup" });
  hook("lead", "SessionStart", old, { source: "resume" });
  assert.deepEqual(chat("lead"), ["old"]);
  assert.match(await restart(), new RegExp(`--resume ${OLD}`));
  // `orc lead stop` removes the state file, but not this.
  await f.run(runLead, "stop", "web");
  assert.match(await restart(), new RegExp(`--resume ${OLD}`));

  const cleared = f.writeTranscriptOf(lead(), NEXT, [{ type: "user", timestamp: at(5), message: { content: "<command-name>/clear</command-name>" } }]);
  hook("lead", "SessionStart", cleared, { source: "clear" });
  assert.deepEqual(chat("lead"), []);
  assert.match(await restart(), new RegExp(`--resume ${NEXT}`));
});

test("a hook that comes late does not bring the old conversation back", async () => {
  await f.run(runLead, "start", "web");
  const old = f.writeTranscriptOf(lead(), OLD, turn("old", 60), TOUCHED);
  const present = f.writeTranscriptOf(lead(), PRESENT, turn("present", 30), 30);
  // A session that already ran before the update.
  hook("lead", "PreToolUse", old);
  assert.deepEqual(chat("lead"), ["old"]);
  hook("lead", "SessionStart", present, { source: "clear" });
  hook("lead", "Stop", old);
  assert.deepEqual(chat("lead"), ["present"]);
  // Without the hook at its start, the next hook of a newer conversation is enough.
  hook("lead", "UserPromptSubmit", f.writeTranscriptOf(lead(), NEXT, turn("next", 5)));
  assert.deepEqual(chat("lead"), ["next"]);
});

test("a hook of a session in another directory changes nothing", async () => {
  await f.run(runLead, "start", "web");
  hook("lead", "SessionStart", f.writeTranscriptOf(lead(), PRESENT, turn("present", 60), 60), { source: "startup" });
  hook("lead", "SessionStart", f.writeTranscriptOf(f.repo, OLD, turn("old", 5)), { source: "fork" });
  hook("lead", "SessionStart", join(f.claudeConfig, "projects", lead().replace(/[^a-zA-Z0-9]/g, "-"), "a b.jsonl"), { source: "fork" });
  assert.deepEqual(chat("lead"), ["present"]);
});

test("a lead that stops in the background before its first turn there continues what it had before", async () => {
  await f.run(runLead, "start", "web");
  const present = f.writeTranscriptOf(lead(), PRESENT, [...turn("present", 60), continuedIn(NEXT, 50)], 60);
  // An older conversation, for example from before a /clear. It did not go on in another file.
  f.writeTranscriptOf(lead(), OLD, turn("old", 3600), TOUCHED);
  hook("lead", "SessionStart", present, { source: "resume" });
  hook("lead", "SessionStart", join(dirname(present), `${NEXT}.jsonl`), { source: "fork" });
  for (const hasFile of [false, true]) {
    if (hasFile) f.writeTranscriptOf(lead(), NEXT, [{ type: "mode" }]);
    assert.deepEqual(chat("lead"), ["present"]);
    assert.ok((await restart()).includes(`--resume ${PRESENT} `));
  }
});

test("a new lead leaves the old conversation behind, also if that one still runs in the background", async () => {
  await f.run(runLead, "start", "web");
  const old = f.writeTranscriptOf(lead(), OLD, turn("old", 60), 60);
  hook("lead", "SessionStart", old, { source: "startup" });
  updateActivity(sessionFiles(f.home, "web", "lead").state, { status: "done" });
  assert.match(await f.run(runLead, "new", "web", "--no-handoff"), new RegExp(`${OLD}.jsonl \\(the old conversation\\)`));
  assert.ok(!options().includes("--resume"));
  f.writeTranscriptOf(lead(), OLD, turn("old", 60), TOUCHED);
  assert.deepEqual(chat("lead"), []);
  f.writeTranscriptOf(lead(), OLD, [...turn("old", 60), ...turn("late", TOUCHED)]);
  hook("lead", "Stop", old);
  assert.ok(!existsSync(join(lead(), "state/lead.conversation")));

  hook("lead", "SessionStart", f.writeTranscriptOf(lead(), PRESENT, turn("present", -1)), { source: "startup" });
  hook("lead", "Stop", old);
  assert.deepEqual(chat("lead"), ["present"]);
});

test("a new lead that does not start brings the old conversation back", async () => {
  await f.run(runLead, "start", "web");
  hook("lead", "SessionStart", f.writeTranscriptOf(lead(), PRESENT, turn("present", 3600), 60), { source: "resume" });
  f.writeTranscriptOf(lead(), OLD, turn("old", 60), 60);
  updateActivity(sessionFiles(f.home, "web", "lead").state, { status: "done" });
  f.intercept = (command) => (command === "new-session" ? { code: 1, stdout: "", stderr: "no" } : undefined);
  await assert.rejects(f.run(runLead, "new", "web", "--no-handoff"));
  f.intercept = () => undefined;
  assert.match(await restart(), new RegExp(`--resume ${PRESENT}`));
});

test("a worker continues its present conversation, and leaves nothing to the next one with its name", async () => {
  await f.run(runNew, "web", "t");
  const present = f.writeTranscript("t", PRESENT, turn("present", -1));
  f.writeTranscript("t", OLD, turn("old", -2), TOUCHED);
  hook("t", "SessionStart", present, { source: "resume" });
  assert.deepEqual(chat("t"), ["present"]);
  f.sessions["orc-web"] = [];
  await f.run(runResume, "web/t");
  assert.match(options(), new RegExp(`--resume ${PRESENT}`));
  assert.deepEqual(chat("t"), ["present"]);

  await f.run(runRm, "web/t");
  for (const id of [OLD, PRESENT]) f.writeTranscript("t", id, turn("old", 60), TOUCHED);
  await f.run(runNew, "web", "t");
  assert.deepEqual(chat("t"), []);
  hook("t", "Stop", present);
  assert.deepEqual(chat("t"), []);
});

test("the settings name the session, because a session in the background gets the environment of another one", async () => {
  await f.run(runLead, "start", "web");
  const { env } = JSON.parse(readFileSync(sessionFiles(f.home, "web", "lead").settings, "utf8"));
  assert.deepEqual(env, { ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: "lead" });
});

test("a transcript that is gone does not stop anything", async () => {
  await f.run(runLead, "start", "web");
  const gone = f.writeTranscriptOf(lead(), PRESENT, turn("present", 5));
  f.writeTranscriptOf(lead(), OLD, turn("old", 60), 60);
  hook("lead", "SessionStart", gone, { source: "startup" });
  rmSync(gone);
  assert.deepEqual(chat("lead"), ["old"]);
  assert.match(await restart(), new RegExp(`--resume ${OLD}`));
});

test("reads the lines of a file from its end, also with lines that are longer than one part", () => {
  const file = join(f.root, "lines");
  // Each letter has 3 bytes, so parts also end in the middle of a letter.
  const lines = ["first", "字".repeat(1_000_000), "", "a".repeat(64 * 1024), "字".repeat(50_000), "half a li"];
  for (const text of [lines.join("\n"), `${lines.join("\n")}\n`, "\n", "one"]) {
    writeFileSync(file, text);
    const found = [...linesFromEnd(file)];
    assert.ok(found.map(({ line }) => line).reverse().join("\n") === text);
    for (const { line, end } of found) assert.ok(readFileSync(file).subarray(0, end).toString().endsWith(line));
  }
});

/** A transcript from before the start of a worker does not count. */
const later = (text: string) => turn(text, -2);

test("finds the last answers and the open turn behind large results of tools", async () => {
  await f.startWorker();
  const state = readState(sessionFiles(f.home, "web", "t").state);
  const result = { type: "user", message: { content: [{ type: "tool_result", content: "x".repeat(1_500_000) }] } };
  const path = f.writeTranscript("t", PRESENT, [...later("one"), ...later("two"), ...later("three")]);
  assert.deepEqual(readSession(f.env, state, 2), { answers: ["two", "three"], working: false });
  appendFileSync(path, [result, result].map((record) => `${JSON.stringify(record)}\n`).join(""));
  assert.deepEqual(readSession(f.env, state, 2), { answers: ["two", "three"], working: true });
  assert.deepEqual(readSession(f.env, state, 9).answers, ["one", "two", "three"]);
  assert.equal(isWorking(f.env, state), true);
});

test("a conversation goes on with a prompt, a new answer or a new transcript, but not with a command", async () => {
  await f.startWorker();
  const state = readState(sessionFiles(f.home, "web", "t").state);
  const command = { type: "user", message: { content: "<command-name>/model</command-name>" } };
  const block = (text: string, id: string) => ({ type: "assistant", message: { id, stop_reason: "end_turn", content: [{ type: "text", text }] } });
  const goesOn = (before: unknown[], after: unknown[]) => {
    const path = f.writeTranscript("t", PRESENT, before);
    const place = presentPlace(f.env, state);
    appendFileSync(path, after.map((record) => `${JSON.stringify(record)}\n`).join(""));
    return hasGoneOn(f.env, state, place);
  };
  const nothing = presentPlace(f.env, state);
  assert.equal(hasGoneOn(f.env, state, nothing), false);
  assert.equal(goesOn(later("a"), []), false);
  assert.equal(goesOn(later("a"), [command, { type: "mode" }]), false);
  assert.equal(goesOn(later("a"), later("b").slice(0, 1)), true);
  assert.equal(goesOn(later("a"), later("b")), true);
  // The second block of the answer that was there before.
  assert.equal(goesOn(later("a"), [block("more", "a")]), false);
  // A prompt that waits during a turn.
  assert.equal(goesOn(later("a").slice(0, 1), [{ type: "queue-operation", operation: "enqueue", content: "b" }]), true);
  // A file without a message is there before the first prompt, and a question can still come.
  assert.equal(goesOn([{ type: "mode" }], [{ type: "mode" }]), false);
  assert.equal(hasGoneOn(f.env, state, nothing), false);
  assert.equal(goesOn([], later("a")), true);

  const place = presentPlace(f.env, state);
  f.writeTranscript("t", NEXT, [command], -9);
  assert.equal(hasGoneOn(f.env, { ...state, conversation: NEXT } as typeof state, place), true);
});
