import assert from "node:assert/strict";
import { readFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { readControl } from "../src/control.ts";
import { runHook } from "../src/hook.ts";
import { runInterrupt } from "../src/interrupt.ts";
import { readMessages } from "../src/mailbox.ts";
import { lockInput } from "../src/send.ts";
import { type Activity, createState, readState, sessionFiles, updateActivity } from "../src/state.ts";
import { Tmux } from "../src/tmux.ts";
import { withFastClock } from "./clock.ts";
import { Fixture } from "./fixture.ts";

const RULE = "─".repeat(40);
const screenOf = (box: string, footer: string) => `● some text\n${RULE}\n❯\u00a0${box}\n${RULE}\n  ⏵⏵ auto mode on${footer}\n  a status line\n`;
const RUNS = " · esc to interrupt";
const PROMPT = { type: "user", message: { content: "q" } };
const STOPPED = { type: "user", message: { content: [{ type: "text", text: "[Request interrupted by user]" }] } };
/** The keys of one stop with an empty input box. */
const STOP = [".", "Escape", "BSpace"];

let f: Fixture;
/** The text in the input box, and if Claude Code can be stopped. The box takes keys as the real one does. */
let box: string;
let runs: boolean;
/** In place of the screen with the input box. */
let other: string | undefined;
let keys: string[];
/** What Claude Code does after Escape. */
let onEscape: () => void;

const state = () => sessionFiles(f.home, "web", "t").state;
const setActivity = (activity: Activity) => updateActivity(state(), activity);
/** All writes of the state seem to come in the same millisecond. With this test in place of Claude Code, they often do. */
const sameTime = () => utimesSync(state(), 1, 1);
const hook = (event: string) => {
  runHook(event, () => "{}", { ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: "t" });
  sameTime();
};
const interrupt = () => f.run(runInterrupt, "t");
/** Nothing here waits for a real process, so no test waits for the seconds of orc. */
const fast = (name: string, run: () => Promise<void>) => test(name, () => withFastClock(run));

beforeEach(async () => {
  f = new Fixture();
  await f.startWorker();
  [box, runs, other, keys] = ["", true, undefined, []];
  onEscape = () => {
    hook("Interrupt");
    runs = false;
  };
  f.tui = {
    tmux: new Tmux(async ([, , ...args]) => {
      const sent = args.includes("send-keys") ? args.slice(args.lastIndexOf("-t") + 2) : [];
      keys.push(...sent);
      for (const key of sent) {
        if (key === "Escape") onEscape();
        else if (key === "BSpace") box = box.slice(0, -1);
        else if (other === undefined) box += key;
      }
      // A text in the box hides the key.
      const screen = other ?? screenOf(box, runs && box === "" ? RUNS : "");
      return { code: 0, stdout: args[0] === "capture-pane" ? screen : "", stderr: "" };
    }),
  };
  setActivity({ status: "working" });
  sameTime();
  f.writeTranscript("t", "a", [PROMPT]);
});

afterEach(() => f.dispose());

fast("stops a turn with one Escape, and the worker is as after Escape in its terminal", async () => {
  createState(sessionFiles(f.home, "web", "lead").state, { ...readState(state()), role: "lead" } as never);
  assert.equal(await interrupt(), "stopped the turn of web/t");
  assert.deepEqual([keys, box], [STOP, ""]);
  const { status, reason } = readState(state());
  assert.deepEqual([status, reason], ["waiting", "idle"]);
  // The user controls the worker, and its lead hears nothing.
  assert.equal(readControl(f.home, "web", "t")?.spoke, false);
  assert.deepEqual(readMessages(f.home, "web", "lead"), []);
});

fast("the input box has a text at the moment of Escape, so the prompt stays in the conversation", async () => {
  const end = onEscape;
  onEscape = () => {
    // What Claude Code does without a text there.
    if (box === "") box = "[from: user] q";
    end();
  };
  await interrupt();
  assert.equal(box, "");
});

fast("two calls at the same time press Escape one time", async () => {
  assert.deepEqual((await Promise.all([interrupt(), interrupt()])).sort(), [
    "another call stops the turn of web/t already",
    "stopped the turn of web/t",
  ]);
  assert.deepEqual(keys, STOP);
});

fast("a message that waited starts a turn: the status says so, and a second call in that moment does not stop it", async () => {
  onEscape = () => {
    hook("Interrupt");
    f.writeTranscript("t", "a", [PROMPT, STOPPED, PROMPT]);
  };
  const first = interrupt();
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(readState(state()).status, "working");
  assert.equal(await interrupt(), "another call stops the turn of web/t already");
  assert.equal(await first, "stopped the turn of web/t\n  a message that waited has started a new turn");
  assert.deepEqual(keys, STOP);
  assert.match(await interrupt(), /^stopped/);
  assert.deepEqual(keys, [...STOP, ...STOP]);
});

fast("the hook sees the next turn before orc does, and the stop still counts", async () => {
  const time = new Date(Date.now() + 1_000).toISOString();
  onEscape = () => {
    const transcript_path = f.writeTranscript("t", "a", [PROMPT, { type: "queue-operation", operation: "enqueue", timestamp: time, content: "next" }]);
    runHook("Interrupt", () => JSON.stringify({ transcript_path }), { ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: "t" });
  };
  assert.equal(await interrupt(), "stopped the turn of web/t\n  a message that waited has started a new turn");
  assert.equal(readState(state()).status, "working");
  assert.deepEqual(keys, STOP);
});

fast("the status stays idle while other hooks of the user run after the stop", async () => {
  onEscape = () => {
    hook("Interrupt");
    f.writeTranscript("t", "a", [PROMPT, STOPPED]);
  };
  assert.equal(await interrupt(), "stopped the turn of web/t");
  assert.equal(readState(state()).reason, "idle");
});

fast("presses nothing if no turn runs", async () => {
  const none = "no turn runs in web/t, so there is nothing to stop";
  runs = false;
  setActivity({ status: "done" });
  assert.equal(await interrupt(), none);
  // A subagent in the background: the hooks say "working", but the transcript has the end of the turn.
  setActivity({ status: "working" });
  f.writeTranscript("t", "a", [{ type: "assistant", message: { stop_reason: "end_turn", content: [{ type: "text", text: "esc to interrupt" }] } }]);
  assert.equal(await interrupt(), none);
  // The words can also stand in the conversation or in the input box.
  other = `● press esc to interrupt\n${screenOf("esc to interrupt", "")}`;
  assert.equal(await interrupt(), none);
  assert.deepEqual(keys, []);
  assert.equal(readControl(f.home, "web", "t"), undefined);
});

fast("a text in the input box stays, and it does not hide the turn from orc", async () => {
  box = "my draft";
  assert.match(await interrupt(), /^stopped the turn of web\/t\n  the input box has a text, so `orc send` refuses .*: "my draft"$/);
  assert.deepEqual([keys, box], [["Escape"], "my draft"]);
});

fast("stops a compaction, for which no hook runs, and sees if it goes on", async () => {
  setActivity({ status: "waiting", reason: "idle" });
  onEscape = () => void (runs = false);
  assert.equal(await interrupt(), "stopped the turn of web/t");
  runs = true;
  onEscape = () => {};
  await assert.rejects(interrupt(), /did not stop within 5 s/);
  assert.equal(box, "");
});

fast("does not answer a dialog, and does not close a menu", async () => {
  for (const name of ["bash", "ask", "plan", "trust"]) {
    other = readFileSync(join(import.meta.dirname, `screens/${name}.txt`), "utf8");
    await assert.rejects(interrupt(), /web\/t shows a dialog, and Escape would answer it \(use "orc approve web\/t"\)/, name);
  }
  other = "a list of agents\n";
  await assert.rejects(interrupt(), /shows no input box, so orc did not press Escape/);
  assert.deepEqual(keys, []);
});

fast("a text that somebody sends at the same time does not meet the character of orc", async () => {
  onEscape = () => {
    setTimeout(() => {
      hook("Interrupt");
      runs = false;
    }, 300);
  };
  const stopped = interrupt();
  while (!keys.includes("Escape")) await new Promise((resolve) => setTimeout(resolve, 5));
  const seen = await lockInput(f.home, "web", "t", async () => box);
  assert.equal(seen, "");
  assert.equal(await stopped, "stopped the turn of web/t");
});

fast("says after some seconds that the turn did not stop, and takes its character out of the box", async () => {
  onEscape = () => {};
  await assert.rejects(interrupt(), /web\/t did not stop within 5 s after Escape/);
  assert.deepEqual([keys, box], [STOP, ""]);
});

fast("only the user can stop a turn, and only in a session that runs", async () => {
  f.callerDomain = "web";
  await assert.rejects(interrupt(), /only the user can stop a turn/);
  f.callerDomain = undefined;
  f.sessions["orc-web"] = [];
  await assert.rejects(interrupt(), /web\/t has exited/);
  assert.deepEqual(keys, []);
});
