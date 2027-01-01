import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { ChatReader } from "../src/chat.ts";
import { check } from "../src/daemon.ts";
import { runLead } from "../src/lead.ts";
import { putMessage, readMessages, tellLead } from "../src/mailbox.ts";
import { runRead } from "../src/read.ts";
import { type Activity, filesDirectory, readState, sessionFiles, updateActivity, writeState } from "../src/state.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(async () => {
  f = new Fixture();
  await f.run(runLead, "start", "web");
  leadIs({ status: "done" });
});

afterEach(() => f.dispose());

const cwd = () => join(f.home, "web");
const files = () => sessionFiles(f.home, "web", "lead");
const handoff = () => join(cwd(), "handoff.md");
const oldHandoff = () => join(cwd(), "state/handoff.old.md");
const inbox = () => readMessages(f.home, "web", "lead");
const leadIs = (activity: Activity) => updateActivity(files().state, activity);
const launches = () => f.calls.filter(({ args }) => args.includes("new-session")).map(({ args }) => args);
const continues = () => launches().at(-1)?.includes("--resume");
/** The text that the last start gave to claude. */
const prompt = () => (launches().at(-1)?.includes(files().prompt) ? readFileSync(files().prompt, "utf8") : undefined);

const turn = (text: string) => [
  { type: "user", message: { content: "q" } },
  { type: "assistant", message: { id: "1", stop_reason: "end_turn", content: [{ type: "text", text }] } },
];
const oldConversation = () => f.writeTranscriptOf(cwd(), "old", turn("Old answer."), 60);
const newConversation = () => f.writeTranscriptOf(cwd(), "new", turn("New answer."));

function writeHandoff(text = "Worker t is on branch b.\nFrom the user: go on.", ageMinutes = 5): void {
  writeFileSync(handoff(), text);
  const time = Date.now() / 1000 - ageMinutes * 60;
  utimesSync(handoff(), time, time);
}

/** The lead ends without a word, and the daemon looks for it later than its pause between two starts. */
async function crash(): Promise<string> {
  f.sessions["orc-web"] = [];
  writeState(files().state, { ...readState(files().state), created: new Date(Date.now() - 120_000).toISOString(), changed: new Date(0).toISOString() });
  return f.run((_, context) => check(context));
}

test("handoff asks the lead one time, and an older file does not look like the new one", async () => {
  writeHandoff("old text");
  putMessage(f.home, "web", "lead", { from: "user", body: "hi" });
  const output = await f.run(runLead, "handoff", "web");
  assert.ok(output.startsWith(`asked web/lead to write the handoff\n  file  ${handoff()}\n  next  orc lead new web `));
  assert.match(output, /warning: the daemon does not run/);
  assert.deepEqual([existsSync(handoff()), readFileSync(oldHandoff(), "utf8")], [false, "old text"]);
  await f.run(runLead, "handoff", "web");
  assert.deepEqual(inbox().map(({ from }) => from), ["user", "orc"]);
  assert.match(inbox()[1]?.body ?? "", /not in the memory of your domain yet/);
  assert.ok(inbox()[1]?.body.includes(`Write the work in progress to ${handoff()}:`));
});

test("handoff needs a lead that runs", async () => {
  writeHandoff();
  f.sessions["orc-web"] = [];
  await assert.rejects(f.run(runLead, "handoff", "web"), /web\/lead does not run .*"orc lead start web".*"orc lead new web --no-handoff"/);
  assert.ok(existsSync(handoff()));
  assert.deepEqual(inbox(), []);
});

test("new starts a lead that gets the handoff and the path of the old transcript", async () => {
  const transcript = oldConversation();
  writeHandoff();
  mkdirSync(join(f.home, "memory/web"), { recursive: true });
  writeFileSync(join(f.home, "memory/web/MEMORY.md"), "- [fresh](fresh.md): A new fact.");
  const output = await f.run(runLead, "new", "web");
  assert.match(output, /^started web\/lead \(new conversation\)\n {2}handoff {5}written 5m ago, now in .*state\/handoff\.old\.md\n/);
  assert.ok(output.includes(`  transcript  ${transcript} (the old conversation)\n  attach      orc attach web/lead`));
  assert.deepEqual([f.sessions["orc-web"], launches().length, continues()], [["lead"], 2, false]);
  assert.match(readFileSync(files().persona, "utf8"), /A new fact\./);

  const text = prompt() ?? "";
  assert.match(text, /^\[orc\] You are the new lead of web\./);
  assert.match(text, /the user could edit it.*\n\n> Worker t is on branch b\.\n> From the user: go on\.\n\n.*`orc ls` and git/);
  assert.ok(text.includes(transcript) && text.includes("do not read all of it"));
  assert.match(text, /Answer now with a short status.*Then wait for the user\.$/);
  assert.deepEqual([existsSync(handoff()), existsSync(oldHandoff())], [false, true]);

  leadIs({ status: "done" });
  await assert.rejects(f.run(runLead, "new", "web"), /there is no handoff/, "a handoff is used one time");
});

test("after new, nobody sees the old conversation as the present one", async () => {
  oldConversation();
  const reader = new ChatReader(100);
  const read = () => reader.read(f.env, readState(files().state), filesDirectory(f.home, "web", "lead"));
  assert.equal(read()?.rows.length, 2);
  await f.run(runLead, "new", "web", "--no-handoff");
  assert.deepEqual(read(), { reset: true, earlier: 0, rows: [], queued: [] });
  await assert.rejects(f.run(runRead, "web/lead"), /web\/lead has no answer yet/);
  newConversation();
  assert.equal(await f.run(runRead, "web/lead"), "New answer.");
  assert.equal(read()?.rows.length, 2);
});

test("new without a handoff refuses and changes nothing, and --no-handoff starts without it", async () => {
  const transcript = oldConversation();
  for (const text of [undefined, " \n"]) {
    if (text !== undefined) writeHandoff(text);
    await assert.rejects(f.run(runLead, "new", "web"), /no handoff in .*handoff\.md \(.*"orc lead handoff web".*"orc lead new web --no-handoff"\)/);
  }
  assert.equal(launches().length, 1);
  assert.equal(await f.run(runRead, "web/lead"), "Old answer.");

  writeHandoff("not for this lead");
  assert.match(await f.run(runLead, "new", "web", "--no-handoff"), /^ {2}handoff {5}not used, now in .*handoff\.old\.md$/m);
  assert.equal(continues(), false);
  assert.match(prompt() ?? "", /without a handoff\. Look at `orc ls`.*handoff\.old\.md`, do not use it/);
  assert.ok(prompt()?.includes(transcript) && !prompt()?.includes("not for this lead"));
  assert.ok(!existsSync(handoff()));
});

test("new refuses while the lead is in a turn, but not after an error", async () => {
  writeHandoff();
  for (const activity of [
    { status: "working" } as const,
    { status: "waiting", reason: "permission" } as const,
    { status: "waiting", reason: "input" } as const,
  ]) {
    leadIs(activity);
    for (const option of [[], ["--no-handoff"]]) {
      await assert.rejects(f.run(runLead, "new", "web", ...option), /in the middle of a turn.*wait until it is done, or run "orc lead stop web" first/);
    }
  }
  assert.deepEqual([launches().length, existsSync(handoff())], [1, true]);
  leadIs({ status: "waiting", reason: "error" });
  assert.match(await f.run(runLead, "new", "web"), /^started web\/lead/);
});

test("new replaces a lead that crashed in a turn, and one that was stopped", async () => {
  writeHandoff();
  leadIs({ status: "working" });
  f.sessions["orc-web"] = [];
  assert.match(await f.run(runLead, "new", "web"), /^started web\/lead/);
  assert.match(prompt() ?? "", /> Worker t/);
  await f.run(runLead, "stop", "web");
  writeHandoff("second");
  assert.match(await f.run(runLead, "new", "web"), /^started web\/lead/);
  assert.match(prompt() ?? "", /> second/);
});

test("the first lead of a domain has nothing to take over", async () => {
  f.addDomain("data", { app: f.repo });
  await assert.rejects(f.run(runLead, "new", "data"), /there is no handoff/);
  assert.match(await f.run(runLead, "new", "data", "--no-handoff"), /^started data\/lead \(new conversation\)\n {2}attach/);
  assert.ok(!launches().at(-1)?.includes(sessionFiles(f.home, "data", "lead").prompt));
});

test("only the user can replace a lead", async () => {
  writeHandoff();
  f.callerDomain = "web";
  f.env.ORC_SESSION = "lead";
  for (const args of [["handoff"], ["new"], ["new", "--no-handoff"]]) {
    await assert.rejects(f.run(runLead, args[0]!, "web", ...args.slice(1)), /only the user can start, stop or replace a lead/);
  }
  assert.deepEqual([launches().length, inbox(), existsSync(handoff())], [1, [], true]);
});

test("mail stays for the new lead, but a request for a handoff does not", async () => {
  putMessage(f.home, "web", "lead", { from: "data", subject: "prepare the handoff to a new lead", body: "mail" });
  await f.run(runLead, "handoff", "web");
  assert.equal(inbox().length, 2);
  await f.run(runLead, "new", "web", "--no-handoff");
  assert.deepEqual(inbox().map(({ body }) => body), ["mail"]);
});

test("a problem that is known before the stop leaves the old lead alone", async () => {
  writeHandoff("x".repeat(128 * 1024));
  await assert.rejects(f.run(runLead, "new", "web"), /the prompt is larger than/);
  writeHandoff();
  mkdirSync(join(f.home, "personas"), { recursive: true });
  writeFileSync(join(f.home, "personas/web.md"), "no front matter");
  await assert.rejects(f.run(runLead, "new", "web"), /personas\/web\.md: must start with/);
  rmSync(join(f.home, "personas/web.md"));
  rmSync(f.claude);
  await assert.rejects(f.run(runLead, "new", "web"), /cannot find "claude" on PATH/);
  assert.ok(!f.calls.some(({ args }) => args.includes("kill-session")));
  assert.deepEqual([f.sessions["orc-web"], existsSync(handoff())], [["lead"], true]);
});

test("a failed start keeps the handoff and the old conversation", async () => {
  oldConversation();
  writeHandoff();
  f.intercept = (command) => (command === "new-session" ? { code: 1, stdout: "", stderr: "no space" } : undefined);
  await assert.rejects(f.run(runLead, "new", "web"), /tmux new-session failed .*no space\n.*"orc lead new web" again, or "orc lead start web"/);
  f.intercept = () => undefined;
  assert.deepEqual([existsSync(handoff()), existsSync(oldHandoff())], [true, false]);
  assert.equal(await f.run(runRead, "web/lead"), "Old answer.");

  assert.match(await crash(), /^started web\/lead again/);
  assert.deepEqual([continues(), prompt()], [true, undefined], "the daemon brings the old lead back");
  assert.match(await f.run(runLead, "new", "web"), /^started web\/lead \(new conversation\)/);
  assert.match(prompt() ?? "", /> Worker t/);
});

test("a failed start after an earlier new continues the conversation of that one", async () => {
  oldConversation();
  await f.run(runLead, "new", "web", "--no-handoff");
  f.writeTranscriptOf(cwd(), "new", turn("New answer."), 0);
  f.intercept = (command) => (command === "new-session" ? { code: 1, stdout: "", stderr: "x" } : undefined);
  await assert.rejects(f.run(runLead, "new", "web", "--no-handoff"));
  f.intercept = () => undefined;
  assert.match(await f.run(runLead, "start", "web"), /continues the last conversation/);
  assert.equal(await f.run(runRead, "web/lead"), "New answer.");
});

test("a crash after new does not repeat the handoff", async () => {
  oldConversation();
  writeHandoff();
  await f.run(runLead, "new", "web");
  assert.match(await crash(), /^started web\/lead again/);
  assert.equal(continues(), false, "the new conversation has not begun, so there is nothing to continue");
  assert.match(prompt() ?? "", /> Worker t/, "claude did not get the handoff yet");

  newConversation();
  assert.match(await crash(), /^started web\/lead again/);
  assert.deepEqual([continues(), prompt()], [true, undefined]);
});

test("a stop and a start directly after new do not continue the old conversation", async () => {
  oldConversation();
  writeHandoff();
  await f.run(runLead, "new", "web");
  await f.run(runLead, "stop", "web");
  assert.match(await f.run(runLead, "start", "web"), /\(new conversation\)/);
  assert.equal(continues(), false);
  assert.match(prompt() ?? "", /> Worker t/, "claude did not get the handoff yet");

  newConversation();
  await f.run(runLead, "stop", "web");
  assert.ok(!existsSync(files().prompt));
  assert.match(await f.run(runLead, "start", "web"), /continues the last conversation/);
  assert.deepEqual([continues(), prompt()], [true, undefined]);
});

test("during new, the daemon starts nothing and the report of a worker is not lost", async () => {
  oldConversation();
  writeHandoff();
  writeState(files().state, { ...readState(files().state), created: new Date(0).toISOString() });
  let during: Promise<string> | undefined;
  f.intercept = (command) => {
    if (command === "kill-session") during = f.run((_, context) => check(context));
    if (command === "new-session") tellLead(f.home, "web", { subject: "web/t is done", body: "ok" });
    return undefined;
  };
  await f.run(runLead, "new", "web");
  assert.equal(await during, "");
  assert.equal(launches().length, 2);
  assert.deepEqual(inbox().map(({ subject }) => subject), ["web/t is done"]);
});
