import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { runWebToken, type Terminal } from "../src/web-token.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;
let file: string;
beforeEach(() => {
  f = new Fixture();
  file = join(f.home, "web-token");
});
afterEach(() => f.dispose());

/** A terminal where the user types the texts, one after each question. */
class FakeTerminal extends EventEmitter {
  screen = "";
  isRaw = false;
  readonly modes: boolean[] = [];
  private readonly texts: string[];

  constructor(texts: string[]) {
    super();
    this.texts = texts;
  }

  get terminal(): Terminal {
    const input = Object.assign(this, {
      isTTY: true,
      setEncoding: () => {},
      resume: () => {},
      pause: () => {},
      setRawMode: (mode: boolean) => void this.modes.push((this.isRaw = mode)),
    });
    const write = (text: string) => {
      this.screen += text;
      if (!/[:\]] $/.test(text)) return;
      assert.ok(this.isRaw, "the terminal itself would show what the user types");
      const next = this.texts.shift();
      setImmediate(() => (next === undefined ? this.emit("end") : this.emit("data", next)));
    };
    return { input: input as unknown as Terminal["input"], output: { isTTY: true, write } };
  }
}

async function run(texts: string[], args: string[] = []): Promise<{ output: string; keyboard: FakeTerminal }> {
  const keyboard = new FakeTerminal(texts);
  const { terminal } = keyboard;
  const output = await f.run((args, context) => runWebToken(args, { ...context, print: (line) => (context.print(line), (keyboard.screen += `${line}\n`)) }, terminal), ...args).finally(() => {
    assert.ok(!keyboard.isRaw, "the terminal is as before");
    assert.equal(keyboard.listenerCount("data"), 0);
  });
  return { output, keyboard };
}

const token = () => readFileSync(file, "utf8");
const isPrivate = () => (statSync(file).mode & 0o777) === 0o600;

test("Enter gives a random token, which orc shows one time", async () => {
  const { output } = await run(["\r"]);
  assert.match(token(), /^[0-9a-f]{48}\n$/);
  assert.ok(isPrivate());
  assert.equal(output.split(token().trim()).length, 2);
  assert.match(output, /This is the login of the page:[^]*To see it again, run: cat .*web-token\n/);
  assert.match(output, /until "make restart-web"/);
  assert.deepEqual(readdirSync(f.home).filter((name) => name.endsWith(".tmp")), []);
});

test("a password needs the same text two times, and the screen never shows it", async () => {
  const { keyboard } = await run(["too1234\r", "with\u001b[Ckey\r", "my password\r", "my passwort\r", "wrong\u0015my passw0\u007ford\r", "my password\r"]);
  assert.equal(token(), "my password\n");
  assert.ok(isPrivate());
  assert.match(keyboard.screen, /only 7 characters\. Try again\.[^]*from an arrow key\. Try again\.[^]*not the same\. Try again\./);
  assert.doesNotMatch(keyboard.screen, /too1234|with|my passw|wrong/);
});

test("a paste with both lines, and letters of several bytes, work", async () => {
  await run(["pässwörd 🔑\npässwörd 🔑\n"]);
  assert.equal(token(), "pässwörd 🔑\n");
});

test("orc asks before it replaces a token, and Ctrl+C changes nothing", async () => {
  writeFileSync(file, "the-token-from-before\n", { mode: 0o600 });
  for (const texts of [["\r"], ["n\r"], ["\u0003"], ["y\r", "\u0003"], ["y\r", "new password\r", "\u0003"], ["y\r"]]) {
    await assert.rejects(run(texts), /^Error: nothing was changed$/);
    assert.equal(token(), "the-token-from-before\n");
  }
  const { keyboard } = await run(["y\r", "new password\r", "new password\r"]);
  assert.match(keyboard.screen, /has a token already, in .*A new one logs all browsers out\.\nReplace it\? \[y\/N\] y\n/);
  assert.equal(token(), "new password\n");
});

test("it writes the file that the config names, also over a file that others can read", async () => {
  const other = join(f.root, "secrets/token");
  const { terminal } = new FakeTerminal(["\r"]);
  await f.run((args, context) => runWebToken(args, { ...context, config: { ...context.config, web: { ...context.config.web, tokenFile: other } } }, terminal));
  assert.match(readFileSync(other, "utf8"), /^[0-9a-f]{48}\n$/);
  assert.ok(!existsSync(file));
  writeFileSync(file, "", { mode: 0o644 });
  await run(["y\r", "\r"]);
  assert.ok(isPrivate());
});

test("only the user can run it, only in a terminal, and never with the password as an argument", async () => {
  await assert.rejects(run(["\r"], ["my password"]), /expected no arguments/);
  const { terminal } = new FakeTerminal([]);
  for (const change of [{ input: { ...terminal.input, isTTY: false } }, { output: { ...terminal.output, isTTY: false } }]) {
    await assert.rejects(f.run((args, context) => runWebToken(args, context, { ...terminal, ...change } as Terminal)), /this command needs a terminal/);
  }
  f.env.ORC_DOMAIN = "web";
  await assert.rejects(run(["\r"]), /only the user can set the login/);
  delete f.env.ORC_DOMAIN;
  f.callerDomain = "web";
  await assert.rejects(run(["\r"]), /only the user can set the login/);
  assert.ok(!existsSync(file));
  // An agent can run `make status`.
  assert.match((await run([], ["--status"])).output, /^The page has no login: .*"make web-token" adds one\.$/);
});

test("the status says if the page has a login, and never shows the token", async () => {
  assert.match((await run([], ["--status"])).output, /^The page has no login/);
  writeFileSync(file, "the-token-from-before\n", { mode: 0o600 });
  assert.equal((await run([], ["--status"])).output, `The page has a login. The token is in ${file}`);
  f.bind = ["100.64.0.7"];
  writeFileSync(file, "short\n");
  await assert.rejects(run([], ["--status"]), /at least 8 characters/);
});
