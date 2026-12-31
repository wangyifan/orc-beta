import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { tick } from "../src/daemon.ts";
import { runHook } from "../src/hook.ts";
import { runLead } from "../src/lead.ts";
import { readMessages } from "../src/mailbox.ts";
import { runNew } from "../src/new.ts";
import { runLs } from "../src/sessions.ts";
import { readState, sessionFiles, updateActivity } from "../src/state.ts";
import { Fixture } from "./fixture.ts";

/** Background tasks are parts of a conversation, such as a shell. For a session in the background, see background.test.ts. */

let f: Fixture;

beforeEach(async () => {
  f = new Fixture();
  await f.run(runNew, "web", "t");
});

afterEach(() => f.dispose());

const [A, B] = [randomUUID(), randomUUID()] as [string, string];
const file = () => sessionFiles(f.home, "web", "t").state;
const ls = async () => /web\/t +app +orc\/web\/t +(\S+(?: \([^)]+\))?)/.exec(await f.run(runLs))?.[1];
const at = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

function hook(event: string, input: object = {}, id = A): void {
  const path = join(f.claudeConfig, "projects", f.worktree("t").replace(/[^a-zA-Z0-9]/g, "-"), `${id}.jsonl`);
  runHook(event, () => JSON.stringify({ transcript_path: path, ...input }), { ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: "t", CLAUDE_PID: "1" });
}

/** The session ends its turn while these tasks run. */
function stop(...ids: string[]): void {
  hook("Stop", { last_assistant_message: "done: ok", background_tasks: ids.map((id) => ({ id, type: "shell", status: "running" })) });
}

const answer = () => ({ type: "assistant", timestamp: at(0), message: { id: "m", stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] } });
/** What Claude Code 2.1.358 writes for a task. Without a status, it is an event of a monitor. */
const note = (id: string, status?: string, operation = "enqueue") => ({
  ...{ type: "queue-operation", operation, timestamp: at(1), sessionId: A },
  content: `<task-notification>\n<task-id>${id}</task-id>\n${status ? `<status>${status}</status>\n` : ""}<summary>Task</summary>\n</task-notification>`,
});

test("orc ls shows the tasks after the word done, and only while the turn is over", async () => {
  f.writeTranscript("t", A, [answer()]);
  hook("SessionStart", { source: "startup" });
  stop("a");
  assert.equal(await ls(), "done (1 task)");
  stop("a", "b", "c");
  assert.equal(await ls(), "done (3 tasks)");
  hook("UserPromptSubmit");
  assert.equal(await ls(), "working");
  stop();
  assert.equal(await ls(), "done");
});

test("a task that ends without a hook does not count any more", async () => {
  hook("SessionStart", { source: "startup" });
  stop("a", "b", "c", "d");
  // An old line, events of a task that goes on, and a text of the user that only looks like the end of a task.
  const prompt = { type: "user", timestamp: at(0), message: { content: note("d", "killed").content } };
  f.writeTranscript("t", A, [answer(), prompt, note("d"), note("a", "killed"), note("b", "stopped")]);
  assert.equal(await ls(), "done (2 tasks)");
  f.writeTranscript("t", A, [answer(), ...["a", "b", "c", "d"].map((id) => note(id, "completed"))]);
  assert.equal(await ls(), "done");
});

test("finds the end of a task before a large record", async () => {
  hook("SessionStart", { source: "startup" });
  stop("a");
  f.writeTranscript("t", A, [answer(), note("a", "killed"), { type: "attachment", timestamp: at(1), text: "x".repeat(200_000) }]);
  assert.equal(await ls(), "done");
});

test("the tasks go on after /clear and in the background, and the note can be in the file before", async () => {
  hook("SessionStart", { source: "startup" });
  stop("a", "b", "c");
  f.writeTranscript("t", A, [answer(), note("a", "killed")]);
  f.writeTranscript("t", B, []);
  hook("SessionStart", { source: "clear" }, B);
  assert.equal(await ls(), "waiting (idle, 2 tasks)");
  f.writeTranscript("t", B, [note("b", "killed")]);
  assert.equal(await ls(), "waiting (idle, 1 task)");
  const C = randomUUID();
  f.writeTranscript("t", C, [note("c", "stopped")]);
  hook("SessionStart", { source: "fork" }, C);
  assert.equal(await ls(), "waiting (idle)");
});

test("a session that ended has no tasks, with and without a hook", async () => {
  hook("SessionStart", { source: "startup" });
  stop("a");
  const sessions = f.sessions["orc-web"]!;
  f.sessions["orc-web"] = [];
  assert.equal(await ls(), "exited");
  f.sessions["orc-web"] = sessions;
  assert.equal(await ls(), "done (1 task)", "opened again from the background");
  updateActivity(file(), { status: "exited" });
  assert.equal(readState(file()).backgroundTaskIds, undefined);
});

test("a worker with a task is done: its lead gets the report, and its slot is free", async () => {
  await f.run(runLead, "start", "web");
  f.domains.web!.maxWorkers = 1;
  await f.run(runNew, "web", "next");
  hook("UserPromptSubmit");
  assert.equal((await f.run(runLs)).includes("queued"), true);
  stop("a");
  assert.deepEqual(readMessages(f.home, "web", "lead").map(({ subject }) => subject), ["web/t is done"]);
  await f.run((_, context) => tick(context));
  assert.match(await f.run(runLs), /web\/next .* starting/);
  assert.equal(await ls(), "done (1 task)");
});
