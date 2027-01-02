import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import type { IPty } from "node-pty";
import { WebSocket } from "ws";
import { readControl, userInstruction } from "../src/control.ts";
import { isTyped } from "../src/web/shared.ts";
import { tick } from "../src/daemon.ts";
import { OrcError } from "../src/errors.ts";
import { runHook } from "../src/hook.ts";
import { runLead } from "../src/lead.ts";
import { readMessages } from "../src/mailbox.ts";
import { runRelease } from "../src/release.ts";
import { runSend } from "../src/send.ts";
import { runAttach, runLs, runRm } from "../src/sessions.ts";
import { type Activity, mailbox, sessionFiles, updateActivity } from "../src/state.ts";
import { Tmux } from "../src/tmux.ts";
import type { TerminalInput } from "../src/web/api.ts";
import { addQuotes } from "../src/web/quotes.ts";
import { Terminals } from "../src/web/terminal.ts";
import { FakeTui } from "./fake-tui.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(async () => {
  f = new Fixture();
  await f.run(runLead, "start", "web");
  await f.startWorker();
  f.tui = new FakeTui();
  // With an open prompt in the transcript, `orc send` does not wait for one.
  const prompt = { type: "user", message: { content: "q" } };
  f.writeTranscript("t", "a", [prompt]);
  f.writeTranscriptOf(join(f.home, "web"), "a", [prompt]);
  is("lead", { status: "working" });
  is("t", { status: "working" });
});

afterEach(() => f.dispose());

const files = () => sessionFiles(f.home, "web", "t");
const is = (session: string, activity: Activity) => updateActivity(sessionFiles(f.home, "web", session).state, activity);
const control = () => readControl(f.home, "web", "t");
const inbox = () => readMessages(f.home, "web", "lead").map(({ subject, body, quiet }) => [subject, body, quiet ?? false]);
const held = () => readMessages(f.home, "web", "t").map(({ from, body }) => [from, body]);

function asLead(): void {
  f.callerDomain = "web";
  f.env.ORC_SESSION = "lead";
}

function asUser(): void {
  f.callerDomain = undefined;
}

function runTick(): Promise<string> {
  asUser();
  return f.run((_, context) => tick(context));
}

/** Returns what the hook prints for Claude. */
function hook(event: string, input: object): string {
  const lines: string[] = [];
  const env = { ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: "t" };
  runHook(event, () => JSON.stringify(input), env, (text) => lines.push(text));
  return lines.join("\n");
}

function userLeft(minutes: number): void {
  const time = Date.now() / 1000 - minutes * 60;
  utimesSync(files().control, time, time);
}

test("while the user controls a worker, texts of the lead wait, and after the release all come in one prompt", async () => {
  await f.run(runSend, "t", "use blue");
  hook("UserPromptSubmit", { prompt: "[from: user] use blue" });
  assert.match(await f.run(runLs), /^web\/t .* working \[user\] /m);

  asLead();
  const answer = await f.run(runSend, "t", "use red");
  assert.match(answer, /^held for web\/t: the user works in this session/);
  await assert.rejects(f.run(runSend, "t", "/clear"), /a command cannot run there/);
  hook("Stop", { last_assistant_message: "done: blue" });
  await runTick();
  assert.deepEqual(f.pasted, ["[from: user] use blue"]);
  assert.deepEqual(held(), [["lead", "use red"]]);

  assert.match(await f.run(runRelease, "t"), /^released web\/t to its lead/);
  await runTick();
  const prompt = f.pasted.at(-1) ?? "";
  assert.match(prompt, /^\[orc\] 2 messages\..*\n\nFrom your lead\n> use red\n\nFrom orc: the user released this session\n> /s);
  assert.match(prompt, /follow the user and say so\.$/);
  assert.deepEqual([held(), control()], [[], undefined]);

  // The turns under the user do not wake the lead. The summary does, and the lead sees all of it.
  hook("UserPromptSubmit", { prompt });
  hook("Stop", { last_assistant_message: "done: blue, as the user asked" });
  assert.deepEqual(inbox(), [
    ["the user wrote to web/t", "use blue", true],
    ["web/t is done", "done: blue", true],
    ["web/t is done", "done: blue, as the user asked", false],
  ]);
});

test("a prompt that the user types takes the control and tells the worker who speaks", () => {
  assert.match(hook("UserPromptSubmit", { prompt: "stop, use green" }), /^\[from: user\] The user typed this prompt/);
  assert.equal(control()?.spoke, true);
  assert.deepEqual(inbox(), [["the user wrote to web/t", "stop, use green", true]]);
});

test("the lead first gets the words of the user, and then what the user quoted", () => {
  const time = "2026-12-31T22:02:11.123Z";
  const quotes = [{ from: "agent", time, extent: "all", text: "long ".repeat(2_000) }, { from: "lead", time, extent: "all", text: "use\nred" }] as const;
  hook("UserPromptSubmit", { prompt: `[from: user] ${addQuotes([...quotes], "stop, use green")}` });
  const [[, body]] = inbox() as [[string, string, boolean]];
  assert.equal(body, `stop, use green\n\nThe user quoted these earlier messages:\n- web/t, ${time}: "${"long ".repeat(40)}…"\n- you, ${time}: "use red"`);
});

test("prompts of orc and of Claude Code itself are not instructions of the user", () => {
  const paste = (text: string) => `\n\n<pasted_content id="1">\n${text}\n</pasted_content id="1">\n`;
  for (const prompt of [
    "",
    "[orc] Task from the user:\n\nx",
    "[from: lead] x",
    paste("[orc] 1 message."),
    "/compact",
    "<task-notification>\nx",
  ]) {
    assert.equal(userInstruction(prompt), undefined, prompt);
    assert.equal(hook("UserPromptSubmit", { prompt }), "");
  }
  assert.equal(control(), undefined);
  assert.deepEqual(userInstruction(paste("<b>x</b>")), { text: "<b>x</b>", typed: true });
  assert.deepEqual(userInstruction(paste("[from: user] a\nb")), { text: "a\nb", typed: false });
});

test("a look at a worker holds the lead, but the release then asks for no summary", async () => {
  assert.match(await f.run(runAttach, "t"), /^the lead waits until you run "orc release web\/t"/);
  assert.equal(control()?.spoke, false);
  hook("Stop", { last_assistant_message: "ok" });
  assert.deepEqual(inbox(), [["web/t is done", "ok", false]]);
  await f.run(runRelease, "t");
  assert.deepEqual([control(), held()], [undefined, []]);
  await assert.rejects(f.run(runRelease, "t"), /you do not control web\/t/);
});

test("a second look does not forget that the user spoke", async () => {
  hook("UserPromptSubmit", { prompt: "x" });
  await f.run(runAttach, "t");
  assert.equal(control()?.spoke, true);
});

test("/rename of the user does not take the worker over, but every other text does", async () => {
  for (const text of ["/rename Fix the login", "/rename 修复", "/rename"]) {
    await f.run(runSend, "t", text);
    assert.equal(control(), undefined, text);
  }
  assert.deepEqual(f.pasted, ["/rename Fix the login", "/rename 修复", "/rename"]);
  for (const text of ["hi", "/model", "/renamed", "/rename x\nand push", `/rename ${"x".repeat(300)}`, " /rename x"]) {
    await f.run(runSend, "t", text);
    assert.ok(control(), text);
    await f.run(runRelease, "t");
  }
  // It also takes nothing away from the user.
  await f.run(runSend, "t", "hi");
  await f.run(runSend, "t", "/rename x");
  assert.ok(control());
});

test("the daemon releases a worker ten minutes after the user left", async () => {
  await f.run(runSend, "t", "x");
  userLeft(9);
  assert.equal(await runTick(), "");
  userLeft(11);
  f.attached.set("web/t", [process.pid]);
  assert.equal(await runTick(), "");
  assert.ok(Date.now() - (control()?.seen ?? 0) < 5_000, "`orc attach` counts as a sign of the user");
  f.attached.clear();
  userLeft(11);
  assert.match(await runTick(), /released web\/t to its lead, because the user was away/);
  assert.equal(control(), undefined);
});

test("a text of the lead does not overtake older texts that wait", async () => {
  await f.run(runAttach, "t");
  asLead();
  await f.run(runSend, "t", "one");
  asUser();
  await f.run(runRelease, "t");
  asLead();
  await f.run(runSend, "t", "two");
  assert.deepEqual(held(), [["lead", "one"], ["lead", "two"]]);
});

test("agents cannot take a worker away from the user", async () => {
  f.tui = undefined;
  await f.run(runAttach, "t");
  asLead();
  await assert.rejects(f.run(runRm, "t"), /only the user can remove it/);
  await assert.rejects(f.run(runRelease, "t"), /only the user can release/);
  await f.run(runSend, "t", "x");
  f.env.ORC_SESSION = "t";
  await assert.rejects(f.run(runSend, "lead", "x"), /only a lead can send a prompt/);
  asUser();
  await f.run(runRm, "t");
  assert.deepEqual([existsSync(files().control), existsSync(mailbox(f.home, "web", "t"))], [false, false]);
});

test("prompts get a tag for a worker, but not for a lead and not in front of a command", async () => {
  await f.run(runSend, "t", "/model opus");
  await f.run(runSend, "lead", "hi");
  await f.run(runRelease, "t");
  asLead();
  await f.run(runSend, "t", "hi");
  assert.deepEqual(f.pasted, ["/model opus", "hi", "[from: lead] hi"]);
});

/** Connects to the web terminal of a session, with a fake tmux client behind it. */
async function openWebTerminal(t: TestContext, session = "web/t") {
  /** What tmux gets, with "held" if the user had the control at that time. */
  const written: [string, "held" | "free"][] = [];
  const log: string[] = [];
  let resized = (_size: string) => {};
  f.tmux.openTerminal = async () => ({
    onData: (listener: (data: string) => void) => (listener("screen"), { dispose: () => {} }),
    onExit: () => ({ dispose: () => {} }),
    write: (data: string | Buffer) => void written.push([String(data), control() ? "held" : "free"]),
    resize: (cols: number, rows: number) => resized(`${cols}x${rows}`),
    pause: () => {},
    resume: () => {},
    kill: () => {},
  });
  const terminals = new Terminals(() => ({ config: f.config, tmux: f.tmux, env: f.env }), (line) => log.push(line));
  const server = createServer().listen(0, "127.0.0.1");
  server.on("upgrade", (request, connection, head) =>
    terminals.open(request, connection, head, new URL(request.url ?? "", "http://localhost").searchParams),
  );
  t.after(() => (terminals.closeAll(), server.close()));
  await once(server, "listening");
  const connect = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/?session=${session}&cols=80&rows=24`);
    await once(socket, "message");
    return socket;
  };
  let socket = await connect();
  const send = (message: TerminalInput) => socket.send(JSON.stringify(message));
  let rows = 0;
  return {
    written,
    log,
    /** Sends the inputs, and waits until the server has handled them. */
    async type(...inputs: string[]) {
      for (const input of inputs) send({ input });
      const size = `80x${++rows}`;
      const done = new Promise<void>((resolve) => (resized = (now) => now === size && resolve()));
      send({ cols: 80, rows });
      await done;
    },
    async reconnect() {
      socket.terminate();
      socket = await connect();
    },
    get socket() {
      return socket;
    },
  };
}

/** Each of them comes from xterm.js 6 in Chromium, or from its source. */
const AUTOMATIC = {
  "device attributes": ["\x1b[?1;2c", "\x1b[>0;276;0c"],
  "state of the terminal": ["\x1b[0n", "\x1b[?2004;1$y", "\x1b[4;2$y", "\x1bP1$r0m\x1b\\"],
  "cursor position": ["\x1b[24;80R", "\x1b[?24;80R"],
  "size of the window": ["\x1b[8;24;80t", "\x1b[4;600;800t"],
  colors: ["\x1b]11;rgb:1717/1717/1717\x1b\\", "\x1b]4;1;rgb:cccc/0000/0000\x07"],
  focus: ["\x1b[I", "\x1b[O"],
  mouse: ["\x1b[<64;62;23M", "\x1b[<0;62;23M", "\x1b[<0;62;23m"],
  "two answers at the same time": ["\x1b[?1;2c\x1b[>0;276;0c"],
};

test("a look at the web terminal does not take the worker over", async (t) => {
  const terminal = await openWebTerminal(t);
  const automatic = Object.values(AUTOMATIC).flat();
  await terminal.type(...automatic);
  await terminal.reconnect();
  await terminal.type("\x1b[I");
  assert.equal(control(), undefined);
  // tmux still gets them, because it asked for them.
  assert.deepEqual(terminal.written, [...automatic, "\x1b[I"].map((input) => [input, "free"]));
  asLead();
  assert.match(await f.run(runSend, "t", "use red"), /^sent to web\/t/);
});

test("what xterm.js sends by itself is not typed, but each key and each paste is", () => {
  for (const [name, inputs] of Object.entries(AUTOMATIC)) for (const input of inputs) assert.equal(isTyped(input), false, name);
  assert.equal(isTyped(""), false);
  const keys = ["a", "1", "\r", "\t", "\x03", "\x7f", "你好", "\x1b", "\x1b[Z", "\x1b[A", "\x1bOA", "\x1b[1;5C", "\x1b[3~", "\x1bOP", "\x1b[15~"];
  // Alt with a letter begins like an answer.
  const alt = ["\x1b[", "\x1b]", "\x1bP", "\x1bO", "\x1bc"];
  const pastes = ["two\rlines", "\x1b[200~text\x1b[201~", "\x1b[200~\x1b[201~", "[I", "\x1b[Ix"];
  for (const input of [...keys, ...alt, ...pastes]) assert.equal(isTyped(input), true, JSON.stringify(input));
});

test("a key in the web terminal takes the worker over before tmux gets it", async (t) => {
  const terminal = await openWebTerminal(t);
  for (const input of ["1", "\x1b", "\x1b[B", "\x1b[200~use blue\x1b[201~"]) {
    await terminal.type(input);
    assert.deepEqual([terminal.written.at(-1), control()?.spoke], [[input, "held"], false]);
    // The next key after a release takes it again.
    await f.run(runRelease, "t");
  }
  await terminal.type("x");
  asLead();
  assert.match(await f.run(runSend, "t", "use red"), /^held for web\/t/);
});

/** Real screens of Claude Code. "trust" is the folder trust dialog of the fake TUI. */
const DIALOGS = ["bash", "edit", "amend", "ask", "multi", "plan"];
const screenOf = (name: string) => readFileSync(join(import.meta.dirname, "screens", `${name}.txt`), "utf8");
const BOX = `${"─".repeat(40)}\n❯\u00a0\n${"─".repeat(40)}\n`;

/** Shows a screen of the test in the place of the fake TUI, and counts the looks at it. */
function showScreen(read: () => string): { looks: number } {
  const count = { looks: 0 };
  f.tmux.captureScreen = async () => (count.looks++, read());
  return count;
}

test("the keys that answer a dialog do not take the worker over, and the messages of the lead arrive", async (t) => {
  const terminal = await openWebTerminal(t);
  const keys = ["\x1b[B", "\x1bOA", "1", "\t", "\x1b[Z", " ", "use blue", "\x7f", "\x1b[200~a paste\x1b[201~", "\r", "\x1b"];
  for (const name of DIALOGS) {
    // Each key changes the dialog, like a cursor that moves.
    let step = 0;
    showScreen(() => screenOf(name).replace(/❯.*(?![^]*❯)/, (line) => `${line} ${step++}`));
    await terminal.type(...keys);
    assert.equal(control(), undefined, name);
  }
  assert.deepEqual(terminal.written, DIALOGS.flatMap(() => keys.map((key) => [key, "free"])));
  f.tui = Object.assign(new FakeTui(), { box: undefined });
  Reflect.deleteProperty(f.tmux, "captureScreen");
  await terminal.type("\x1b[B", "\r");
  assert.equal(control(), undefined, "trust");

  f.tui = new FakeTui();
  is("t", { status: "done" });
  asLead();
  assert.match(await f.run(runSend, "t", "use red"), /^sent to web\/t/);
});

test("the first key after an answer takes the worker over, also while the status still says that the dialog is open", async (t) => {
  const terminal = await openWebTerminal(t);
  let screen = screenOf("bash");
  showScreen(() => screen);
  is("t", { status: "waiting", reason: "permission" });
  await terminal.type("1");
  screen = BOX;
  await terminal.type("x");
  assert.deepEqual(terminal.written, [["1", "free"], ["x", "held"]]);
});

test("a fast key after an answer waits until the old dialog is gone", async (t) => {
  const terminal = await openWebTerminal(t);
  let screen = screenOf("bash");
  showScreen(() => screen);
  const answered = terminal.type("1", "x", "y");
  setTimeout(() => (screen = BOX), 60);
  await answered;
  assert.deepEqual(terminal.written, [["1", "free"], ["x", "held"], ["y", "held"]]);
});

test("keys that cannot close a dialog do not slow down the next key", async (t) => {
  const terminal = await openWebTerminal(t);
  showScreen(() => screenOf("bash"));
  const begin = Date.now();
  await terminal.type(...Array<string>(100).fill("\x1b[D"));
  assert.ok(Date.now() - begin < 1_000);
  assert.equal(control(), undefined);
});

test("a key in a dialog keeps the control of the user, without a look at the screen", async (t) => {
  const terminal = await openWebTerminal(t);
  hook("UserPromptSubmit", { prompt: "use green" });
  const count = showScreen(() => screenOf("bash"));
  userLeft(9);
  await terminal.type("1");
  assert.ok(Date.now() - control()!.seen < 1_000);
  assert.deepEqual([control()?.spoke, count.looks], [true, 0]);
});

test("a key does not reach a session whose screen is gone", async (t) => {
  const terminal = await openWebTerminal(t);
  showScreen(() => {
    throw new OrcError("no session");
  });
  terminal.socket.send('{"input":"1"}');
  assert.equal((await once(terminal.socket, "close"))[0], 4000);
  assert.deepEqual([terminal.written, control()], [[], undefined]);
});

test("the keys keep the time of the control correct without a write for each", async (t) => {
  const terminal = await openWebTerminal(t);
  hook("UserPromptSubmit", { prompt: "use green" });
  userLeft(9);
  await terminal.type("\x1b[I");
  assert.ok(Date.now() - control()!.seen > 8 * 60_000, "an automatic answer is no sign of the user");
  await terminal.type("a");
  const { seen, spoke } = control()!;
  assert.ok(Date.now() - seen < 1_000);
  assert.equal(spoke, true, "a key does not forget that the user spoke");
  await terminal.type("b", "c");
  assert.ok(control()!.seen - seen < 1_000);
  assert.deepEqual(terminal.written.map(([input]) => input), ["\x1b[I", "a", "b", "c"]);
});

test("a key at a lead changes nothing for others, because a lead has no lead", async (t) => {
  const terminal = await openWebTerminal(t, "web/lead");
  await terminal.type("x");
  assert.deepEqual([terminal.written, readControl(f.home, "web", "lead")], [[["x", "free"]], undefined]);
});

test("a key that cannot take the worker over does not reach tmux", async (t) => {
  const terminal = await openWebTerminal(t);
  mkdirSync(files().control);
  terminal.socket.send('{"input":"x"}');
  const [code, reason] = await once(terminal.socket, "close");
  assert.deepEqual([code, terminal.written], [4000, []]);
  assert.match(String(reason), /^EISDIR/);
  assert.match(terminal.log.join("\n"), /^error: terminal: Error: EISDIR/);
});

test("an open web terminal does not keep the control, but `orc attach` does", async (t) => {
  // A real client process, because the daemon finds its mark in the environment. The program must not belong to
  // macOS, which hides the environment of its own programs. Node itself says "ready": the environment is empty for a
  // moment during the exec.
  const program = `#!/bin/sh\nexec '${process.execPath}' -e 'console.log("ready"); setTimeout(() => {}, 60000)'\n`;
  writeFileSync(join(f.root, "bin/tmux"), program, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${join(f.root, "bin")}:${path}`;
  t.after(() => (process.env.PATH = path));
  const client = (await new Tmux().openTerminal("web", "t", 80, 24)) as IPty;
  t.after(() => client.kill());
  await new Promise<string>((resolve) => client.onData(resolve));

  await f.run(runAttach, "t");
  f.attached.set("web/t", [client.pid]);
  userLeft(9);
  const { seen } = control()!;
  assert.equal(await runTick(), "");
  assert.equal(control()?.seen, seen);
  f.attached.set("web/t", [client.pid, process.pid]);
  userLeft(11);
  assert.equal(await runTick(), "");
  assert.ok(Date.now() - control()!.seen < 5_000);
  f.attached.set("web/t", [client.pid]);
  userLeft(11);
  assert.match(await runTick(), /released web\/t to its lead, because the user was away/);
  assert.equal(control(), undefined);
});
