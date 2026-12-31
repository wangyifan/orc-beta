import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { runLead } from "../src/lead.ts";
import { runRead } from "../src/read.ts";
import { runLs, runRm } from "../src/sessions.ts";
import { presentFile, readState, sessionFiles, updateActivity } from "../src/state.ts";
import { Tmux } from "../src/tmux.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(() => {
  f = new Fixture();
  f.addDomain("data", { app: f.repo });
});

afterEach(() => f.dispose());

const files = () => sessionFiles(f.home, "web", "lead");
const cwd = () => join(f.home, "web");
const launch = () => f.calls.findLast(({ args }) => args.includes("new-session"))?.args ?? [];
const answer = { type: "assistant", message: { id: "1", stop_reason: "end_turn", content: [{ type: "text", text: "Hi." }] } };

test("starts claude in the directory of the domain with the rights and the persona of a lead", async () => {
  assert.match(await f.run(runLead, "start", "web"), /^started web\/lead \(new conversation\)/);
  const args = launch();
  assert.deepEqual(args.slice(args.indexOf("new-session"), args.indexOf("-e")), ["new-session", "-d", "-x", "120", "-y", "50", "-s", "lead", "-c", cwd()]);
  assert.ok(args.includes("ORC_SESSION=lead"));
  assert.ok(!args.includes("--resume"));
  assert.match(readFileSync(files().persona, "utf8"), /^# Role: lead/);
  const { allow, deny } = JSON.parse(readFileSync(files().settings, "utf8")).permissions;
  assert.ok(allow.includes("Bash(orc *)") && allow.includes(`Read(/${f.repo}/**)`));
  assert.ok(deny.includes(`Edit(/${f.home}/memory/data/**)`));
  assert.match(await f.run(runLs), /^web\/lead {2}- {5}- {7}starting {2}0m$/m);
  await assert.rejects(f.run(runLead, "start", "web"), /web\/lead already runs/);
  await assert.rejects(f.run(runRm, "web/lead"), /is a lead \(use "orc lead stop web"\)/);
});

test("a lead keeps the settings of the user, also if workers have a model and an effort", async () => {
  f.domains.web!.worker = { model: "opus", effort: "high" };
  await f.run(runLead, "start", "web");
  assert.ok(!launch().includes("--model") && !launch().includes("--effort"));
  assert.equal(JSON.parse(readFileSync(files().settings, "utf8")).env.CLAUDE_CODE_EFFORT_LEVEL, undefined);
});

test("continues the last conversation after a stop and after a reboot", async () => {
  await f.run(runLead, "start", "web");
  f.writeTranscriptOf(cwd(), "a", [{ type: "mode" }]);
  await f.run(runLead, "stop", "web");
  assert.ok(!existsSync(files().state));
  await f.run(runLead, "start", "web");
  assert.ok(!launch().includes("--resume"), "a transcript without an answer is no conversation");

  f.writeTranscriptOf(cwd(), "a", [answer], 3600);
  updateActivity(files().state, { status: "working" });
  f.sessions["orc-web"] = [];
  assert.match(await f.run(runLead, "start", "web"), /continues the last conversation/);
  assert.ok(launch().join(" ").includes("--resume a --system-prompt-snapshot off --settings"));
  assert.equal(readState(files().state).status, "starting");
  assert.equal(await f.run(runRead, "web/lead"), "Hi.");
});

test("stop needs a lead, and also cleans up after a lead that exited", async () => {
  await assert.rejects(f.run(runLead, "stop", "web"), /web has no lead/);
  await f.run(runLead, "start", "web");
  f.sessions["orc-web"] = [];
  assert.equal(await f.run(runLead, "stop", "web"), "stopped web/lead");
  assert.equal(await f.run(runLs), "no sessions");
});

test("rejects agents, bad arguments and a missing orc program", async () => {
  await assert.rejects(f.run(runLead, "again", "web"), /expected start, stop, restart, handoff or new/);
  await assert.rejects(f.run(runLead, "stop", "web", "--no-handoff"), /belongs to "orc lead new"/);
  f.callerDomain = "web";
  for (const action of ["stop", "restart"]) await assert.rejects(f.run(runLead, action, "web"), /only the user can start, stop or replace a lead/);
  f.callerDomain = undefined;
  rmSync(join(f.root, "bin/orc"));
  await assert.rejects(f.run(runLead, "start", "web"), /cannot find "orc" on PATH/);
  assert.ok(!existsSync(files().state));
});

test("restart continues the conversation with the present persona and keeps the last answer", async () => {
  await f.run(runLead, "start", "web");
  f.writeTranscriptOf(cwd(), "a", [answer]);
  updateActivity(files().state, { status: "done", message: "Hi." });
  const { result } = readState(files().state);
  f.domains.web!.checks.push("make test");
  assert.match(await f.run(runLead, "restart", "web"), /^restarted web\/lead \(continues the conversation\)/);
  assert.deepEqual(f.calls.slice(-2).map(({ args }) => ["kill-session", "new-session"].find((name) => args.includes(name))), ["kill-session", "new-session"]);
  assert.ok(launch().join(" ").includes("--resume a --system-prompt-snapshot off"));
  assert.match(readFileSync(files().persona, "utf8"), /`make test`/);
  assert.equal(readState(files().state).status, "starting");
  assert.deepEqual(readState(files().state).result, result);
  assert.deepEqual(f.sessions["orc-web"], ["lead"]);
});

test("restart refuses in a turn, with an open question and without a lead, and stops nothing", async () => {
  await assert.rejects(f.run(runLead, "restart", "web"), /web\/lead does not run \(start it with "orc lead start web"\)/);
  await f.run(runLead, "start", "web");
  const refuses = async (pattern: RegExp) => {
    await assert.rejects(f.run(runLead, "restart", "web"), pattern);
    assert.ok(!f.calls.some(({ args }) => args.includes("kill-session")));
  };
  updateActivity(files().state, { status: "working" });
  await refuses(/is in the middle of a turn/);
  for (const reason of ["permission", "input"] as const) {
    updateActivity(files().state, { status: "waiting", reason });
    await refuses(/has a question for you/);
  }
  // A question that no hook told, such as the trust dialog.
  updateActivity(files().state, { status: "waiting", reason: "idle" });
  const screen = readFileSync(join(import.meta.dirname, "screens/trust.txt"), "utf8");
  f.tui = { tmux: new Tmux(async (args) => ({ code: 0, stdout: args.includes("capture-pane") ? screen : "", stderr: "" })) };
  await refuses(/has a question for you/);
  f.tui = undefined;

  updateActivity(files().state, { status: "waiting", reason: "error" });
  await f.run(runLead, "restart", "web"); // An error of the API ends a turn.
});

test("restart looks for the problems of the start before it stops the lead", async () => {
  await f.run(runLead, "start", "web");
  updateActivity(files().state, { status: "done" });
  mkdirSync(join(f.home, "personas"));
  writeFileSync(join(f.home, "personas/web.md"), "broken");
  await assert.rejects(f.run(runLead, "restart", "web"), /web\.md: must start with/);
  rmSync(join(f.home, "personas/web.md"));
  rmSync(join(f.root, "bin/orc"));
  await assert.rejects(f.run(runLead, "restart", "web"), /cannot find "orc" on PATH/);
  assert.deepEqual(f.sessions["orc-web"], ["lead"]);

  // Another failure leaves the state file, so the daemon tries again.
  writeFileSync(join(f.root, "bin/orc"), "", { mode: 0o755 });
  f.intercept = (command) => (command === "new-session" ? { code: 1, stdout: "", stderr: "no" } : undefined);
  await assert.rejects(f.run(runLead, "restart", "web"), /tmux new-session failed/);
  assert.ok(existsSync(files().state));
});

test("restart also takes a lead out of the background of Claude Code", async () => {
  await f.run(runLead, "start", "web");
  const id = "11111111-1111-4111-8111-111111111111";
  f.writeTranscriptOf(cwd(), id, [answer]);
  writeFileSync(presentFile(cwd()), `${id}\n`);
  f.addAgent(id, { pid: 4_000_000 });
  updateActivity(files().state, { status: "done" });
  f.sessions["orc-web"] = [];
  assert.match(await f.run(runLead, "restart", "web"), /stopped "a task" .*\nrestarted web\/lead \(continues/);
  assert.deepEqual(f.agents, []);
  assert.deepEqual(f.sessions["orc-web"], ["lead"]);
});
