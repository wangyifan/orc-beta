import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { runApprove } from "../src/approve.ts";
import { parseDialog } from "../src/dialog.ts";
import { runNew } from "../src/new.ts";
import { runSend } from "../src/send.ts";
import { runLs } from "../src/sessions.ts";
import { type Activity, sessionFiles, readState, updateActivity } from "../src/state.ts";
import { Tmux } from "../src/tmux.ts";
import { withFastClock } from "./clock.ts";
import { ACCOUNT_OPTIONS, accountScreen, cursorAfter } from "./fake-account.ts";
import { Fixture } from "./fixture.ts";

/** Real screens of Claude Code 2.1.358, from `tmux capture-pane -e`. */
const screen = (name: string) => readFileSync(join(import.meta.dirname, "screens", `${name}.txt`), "utf8");
const RULE = "─".repeat(100);
const BOX = `● All done.\n\n${RULE}\n❯\u00a0\n${RULE}\n  auto mode on\n`;
const WIDTHS = [138, 100, 80, 60, 53, 50, 46, 40, 36];

test("reads the question about the account at each width, with its own options", () => {
  for (const isCompact of [false, true]) {
    for (const width of WIDTHS) {
      for (const cursor of ACCOUNT_OPTIONS.keys()) {
        const dialog = parseDialog(accountScreen(cursor, width, isCompact));
        assert.deepEqual(dialog?.options.map(({ label }) => label), ACCOUNT_OPTIONS, `width ${width}`);
        assert.deepEqual([dialog?.cursor, dialog?.isQuestion, dialog?.escape], [cursor, true, "exit"]);
      }
    }
  }
});

test("a question keeps its topic in another window size, but another question has its own", () => {
  const topics = WIDTHS.map((width) => parseDialog(accountScreen(0, width))?.topic);
  assert.equal(new Set(topics).size, 1);
  assert.notEqual(topics[0], parseDialog(accountScreen().replace("new@", "next@"))?.topic);
});

test("an option in a narrow window can have two lines", () => {
  const dialog = parseDialog(screen("trust-narrow"));
  assert.deepEqual([dialog?.options.map(({ label }) => label), dialog?.isQuestion], [["No, exit", "Yes, I trust this folder"], true]);
});

test("each dialog of Claude Code is a question, and a menu or a text is none", () => {
  for (const name of ["ask", "multi", "plan", "amend", "trust", "bash", "edit"]) assert.equal(parseDialog(screen(name))?.isQuestion, true, name);
  for (const name of ["model", "model-key", "transcript", "shell"]) assert.notEqual(parseDialog(screen(name))?.isQuestion, true, name);
  // The menu of a command that is complete does not hide a question.
  assert.equal(parseDialog(`❯ /model\n  ⎿  Kept model as Opus\n\n${accountScreen()}`)?.isQuestion, true);
  assert.equal(parseDialog(`❯ /model\n  ⎿  Kept model as Opus\n${accountScreen().split("\n").slice(2).join("\n")}`)?.isQuestion, true);
  assert.notEqual(parseDialog(accountScreen().replace("esc to exit", "esc to interrupt"))?.isQuestion, true);
});

// The tests below cover the status of a session.
let f: Fixture;
/** What the terminal shows. A test can change it with each look. */
let shown: () => string;
let looks: number;
let keys: string[];
let onKey: (key: string) => void;

beforeEach(async () => {
  f = new Fixture();
  await f.startWorker();
  [shown, looks, keys, onKey] = [() => BOX, 0, [], () => {}];
  f.tui = {
    tmux: new Tmux(async ([, , ...args]) => {
      const at = args.indexOf("send-keys");
      for (const key of at < 0 ? [] : args.slice(at + 3)) {
        keys.push(key);
        onKey(key);
      }
      if (args[0] !== "capture-pane") return { code: 0, stdout: "", stderr: "" };
      looks++;
      return { code: 0, stdout: shown(), stderr: "" };
    }),
  };
});

afterEach(() => f.dispose());

const fast = (name: string, run: () => Promise<void>) => test(name, () => withFastClock(run));

const file = () => sessionFiles(f.home, "web", "t").state;
const is = (activity: Activity) => updateActivity(file(), activity);
const status = async () => /web\/t +app +orc\/web\/t +(\S+(?: \(\w+\))?)/.exec(await f.run(runLs))?.[1];

fast("a question on the screen wins over each status of a hook, and the status comes back without a hook", async () => {
  for (const [activity, text] of [
    [{ status: "done" }, "done"],
    [{ status: "working", tool: "Bash" }, "working (Bash)"],
    [{ status: "waiting", reason: "idle" }, "waiting (idle)"],
    [{ status: "waiting", reason: "error" }, "waiting (error)"],
    [{ status: "starting" }, "starting"],
  ] as [Activity, string][]) {
    is(activity);
    const before = readFileSync(file(), "utf8");
    shown = () => accountScreen();
    assert.equal(await status(), "waiting (input)");
    shown = () => BOX;
    assert.equal(await status(), text);
    assert.equal(readFileSync(file(), "utf8"), before);
  }
  f.sessions["orc-web"] = [];
  assert.equal(await status(), "exited");
});

fast("a dialog that is gone after 100 ms, and a menu, change nothing", async () => {
  is({ status: "done" });
  const end = Date.now() + 100;
  shown = () => (Date.now() < end ? accountScreen() : BOX);
  assert.equal(await status(), "done");
  assert.equal(looks, 2);
  for (const name of ["model", "model-key", "transcript", "shell"]) {
    shown = () => screen(name);
    assert.equal(await status(), "done");
  }
});

fast("a hook that comes after its dialog keeps its reason", async () => {
  is({ status: "working" });
  shown = () => screen("bash");
  setTimeout(() => is({ status: "waiting", reason: "permission", message: "Bash: curl" }), 50);
  assert.equal(await status(), "waiting (permission)");
});

test("one tmux command reads all sessions, also if one of them has just ended", async () => {
  await f.run(runNew, "web", "u");
  let count = 0;
  const tmux = new Tmux(async (args) => {
    count++;
    const names = args.flatMap((arg, i) => (args[i - 1] === "-t" && args[i - 2] === "-p" && args[i - 3] === "-e" ? [arg] : []));
    if (names.includes("=gone:")) return { code: 1, stdout: "", stderr: "can't find pane" };
    return { code: 0, stdout: names.map((name) => `3\n${name}\n\n\n`).join(""), stderr: "" };
  });
  const expected = [["t", "=t:\n\n\n"], ["u", "=u:\n\n\n"]];
  assert.deepEqual([...(await tmux.captureScreens("web", ["t", "u"]))], expected);
  assert.equal(count, 1);
  assert.deepEqual([...(await tmux.captureScreens("web", ["t", "gone", "u"]))], expected);
});

fast("each number selects its own option of the question about the account, at each width", async () => {
  for (const width of [138, 50, 40]) {
    for (const index of ACCOUNT_OPTIONS.keys()) {
      is({ status: "done" });
      let cursor = 0;
      let chosen: number | undefined;
      shown = () => (chosen === undefined ? accountScreen(cursor, width) : BOX);
      onKey = (key) => (key === "Enter" ? (chosen = cursor) : (cursor = cursorAfter(cursor, key)));
      const { id = "" } = parseDialog(shown()) ?? {};
      assert.equal(await f.run(runApprove, "t", String(index + 1), "--dialog", id), "answered web/t");
      assert.equal(chosen, index);
      // The next hook writes the status. orc does not guess it.
      assert.equal(readState(file()).status, "done");
    }
  }
});

fast("cancel does not press Escape if that ends the session", async () => {
  shown = () => accountScreen();
  await assert.rejects(f.run(runApprove, "t", "cancel"), /Escape would end this session/);
  assert.deepEqual(keys, []);
});

fast("orc send says that a question is open instead of a turn", async () => {
  is({ status: "done" });
  const typed = (text: string) => `${RULE}\n❯\u00a0${text}\n${RULE}\n`;
  let text = "";
  let sentAt = 0;
  f.tui = {
    tmux: new Tmux(async ([, , ...args]) => {
      if (args[0] === "paste-buffer") text = "hi";
      if (args.at(-1) === "Enter") [text, sentAt] = ["", Date.now()];
      // The question comes a moment after Enter.
      const asks = sentAt > 0 && Date.now() - sentAt > 150;
      return { code: 0, stdout: args[0] === "capture-pane" ? (asks ? accountScreen() : typed(text)) : "", stderr: "" };
    }),
  };
  f.callerDomain = "web";
  f.env.ORC_SESSION = "lead";
  assert.match(await f.run(runSend, "t", "hi"), /^sent, but web\/t now asks the user a question\n {2}only the user can answer it/);
  await assert.rejects(f.run(runApprove, "t", "1"), /only the user can answer a dialog/);
});
