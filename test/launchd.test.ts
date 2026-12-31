import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { DAEMON_LOCK } from "../src/daemon-status.ts";
import { agentText, type AgentOptions, installAgents, protectedPaths, removeAgents } from "../src/launchd.ts";
import { tryLock } from "../src/lock.ts";
import type { ProcessResult } from "../src/process.ts";
import { withFastClock } from "./clock.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;
let options: AgentOptions;
let calls: string[];
/** The services that the fake launchd knows. */
let loaded: Set<string>;
let isLoggedIn: boolean;
/** How often a service is still there after its `bootout`, and how often a start fails. */
let slowStops: number;
let failedStarts: number;

beforeEach(() => {
  f = new Fixture();
  options = { directory: join(f.root, "LaunchAgents"), shell: "/bin/zsh" };
  [calls, loaded, isLoggedIn, slowStops, failedStarts] = [[], new Set(), true, 0, 0];
});
afterEach(() => f.dispose());

const DOMAIN = `gui/${process.getuid?.()}`;
const OK = { code: 0, stdout: "", stderr: "" };

async function launchctl(program: string, [action = "", target = "", file = ""]: string[]): Promise<ProcessResult> {
  assert.equal(program, "launchctl");
  if (action === "print") {
    if (target === DOMAIN) return { ...OK, code: isLoggedIn ? 0 : 113 };
    if (loaded.has(target)) return OK;
    if (slowStops > 0) return slowStops--, OK;
    return { ...OK, code: 113 };
  }
  calls.push([action, target, file].join(" ").replaceAll(`${DOMAIN}/`, "").trim());
  if (action === "bootout") loaded.delete(target);
  if (action === "bootstrap") {
    if (failedStarts > 0) return failedStarts--, { ...OK, code: 5, stderr: "Bootstrap failed: 5: Input/output error\n" };
    loaded.add(`${target}/${/<key>Label<\/key>\s*<string>(.*)<\/string>/.exec(readFileSync(file, "utf8"))?.[1]}`);
  }
  return OK;
}

const install = () => withFastClock(() => f.run((_, context) => installAgents(context, launchctl, options)));
const remove = () => f.run((_, context) => removeAgents(context, launchctl, options));
const files = () => (existsSync(options.directory!) ? readdirSync(options.directory!).sort() : []);

test("install writes both agents and starts them, and remove takes them away", async () => {
  const output = await install();
  assert.match(output, /^started orc-daemon and orc-web \(files in /);
  assert.match(output, /tail -F \/.*\/logs\/daemon\.log \/.*\/logs\/web\.log/);
  const file = (name: string) => join(options.directory!, `${name}.plist`);
  const start = (name: string) => [`enable ${name}`, `bootstrap ${DOMAIN} ${file(name)}`];
  assert.deepEqual(calls, [...start("orc-daemon"), ...start("orc-web")]);
  assert.deepEqual(files(), ["orc-daemon.plist", "orc-web.plist"]);
  const words = [...readFileSync(file("orc-web"), "utf8").matchAll(/<string>(.*)<\/string>/g)].map(([, word]) => word);
  assert.match(words[1] ?? "", /^\/.*\/scripts\/service-macos\.sh$/);
  assert.ok(existsSync(words[1] ?? ""));
  assert.equal(words[2], join(f.home, "logs/web.log"));
  assert.match(words.slice(3).join(" "), /^\/.*node \/.*\/cli\.js web /);
  assert.deepEqual(words.slice(6), [f.home, "/bin/zsh", "Interactive"]);

  calls.length = 0;
  assert.equal(await remove(), "removed orc-daemon and orc-web");
  assert.deepEqual(calls, ["bootout orc-daemon", "bootout orc-web"]);
  assert.deepEqual([files(), loaded.size], [[], 0]);
  await assert.rejects(remove(), /the services are not installed/);
});

test("a second install waits for the end of the old services", async () => {
  await install();
  calls.length = 0;
  slowStops = 2;
  failedStarts = 1;
  await install();
  assert.deepEqual(calls.slice(0, 2), ["bootout orc-daemon", "bootout orc-web"]);
  assert.equal(calls.filter((call) => call.startsWith("bootstrap")).length, 3, "a refused start gets another try");
  assert.equal(loaded.size, 2);
});

test("install reports what launchd refuses", async () => {
  failedStarts = 5;
  await assert.rejects(install(), /launchctl bootstrap failed: Bootstrap failed: 5/);
});

test("install refuses without a login at the screen, next to another daemon, and with another shell", async () => {
  isLoggedIn = false;
  await assert.rejects(install(), /logged in at the screen of this Mac/);
  isLoggedIn = true;
  const unlock = await tryLock(f.home, DAEMON_LOCK);
  await assert.rejects(install(), /a daemon runs outside of the service/);
  await unlock?.();
  options.shell = "/opt/homebrew/bin/fish";
  await assert.rejects(install(), /need bash or zsh as your login shell, not \/opt\/homebrew\/bin\/fish/);
  assert.deepEqual([calls, files()], [[], []]);
});

test("a prefix gives a trial its own services", async () => {
  options.prefix = "orc-trial";
  await install();
  assert.deepEqual(files(), ["orc-trial-daemon.plist", "orc-trial-web.plist"]);
  assert.deepEqual([...loaded], [`${DOMAIN}/orc-trial-daemon`, `${DOMAIN}/orc-trial-web`]);
});

test("an agent keeps the tmux servers, starts again after a crash, and quotes for XML", () => {
  const text = agentText("l", { ORC_HOME: "/a & b" }, ["/x/<y>"]);
  assert.ok(text.includes("<string>/a &amp; b</string>"));
  assert.ok(text.includes("<string>/x/&lt;y&gt;</string>"));
  assert.match(text, /<key>AbandonProcessGroup<\/key>\s*<true\/>/);
  assert.match(text, /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/);
  assert.match(text, /<key>RunAtLoad<\/key>\s*<true\/>/);
});

test("macOS accepts the file of an agent", { skip: process.platform !== "darwin" }, () => {
  const file = join(f.root, "a.plist");
  writeFileSync(file, agentText("l", { ORC_HOME: "/a & b" }, ["/x/<y>"]));
  assert.match(execFileSync("plutil", ["-lint", file], { encoding: "utf8" }), /OK/);
});

test("install warns about a repo in a directory that macOS protects", async () => {
  f.addDomain("a", { notes: "/Users/u/Documents/notes", app: "/Users/u/projects/app", x: "/Users/u/Documents-old/x" });
  f.addDomain("b", { notes: "/Users/u/Documents/notes" });
  assert.deepEqual(protectedPaths(f.config, "/Users/u"), ["/Users/u/Documents/notes"]);
  assert.doesNotMatch(await install(), /warning/);
});

const WRAPPER = join(import.meta.dirname, "../scripts/service-macos.sh");
/** The bash of macOS closes the files that it inherits, from 3 on. This stands in for it on Linux, and with zsh too. */
const CLOSE_FILES = "exec 3>&- 4>&- 5>&- 6>&- 7>&- 8>&- 9>&-";

for (const [shell, file] of [["bash", ".bash_profile"], ["zsh", ".zprofile"]] as const) {
  const path = [`/bin/${shell}`, `/usr/bin/${shell}`].find(existsSync);

  /** Runs a program in the wrapper, and returns its exit code and what the wrapper printed. */
  const runWrapper = (profile: string, log: string, ...program: string[]) => {
    writeFileSync(join(f.root, file), profile);
    const login = join(f.root, "login-shell");
    writeFileSync(login, `#!/bin/sh\n${CLOSE_FILES}\nexec ${path} "$@"\n`, { mode: 0o755 });
    const env = { PATH: process.env.PATH, HOME: f.root, SHELL: login, log: "of the user" };
    const { status, stdout, stderr } = spawnSync(WRAPPER, [log, ...program], { env, encoding: "utf8" });
    return { status, stdout, stderr };
  };
  const options = { skip: path === undefined && `no ${shell}` };

  test(`the wrapper gives the program the environment of a new terminal with ${shell}`, options, () => {
    const log = join(f.root, "my log");
    writeFileSync(log, "before\n");
    const script = 'echo "$FROM_PROFILE|$log|$#|$1|$2"; echo error >&2; exit 3';
    const profile = "echo noise; echo noise >&2; export FROM_PROFILE='a b'\n";
    assert.deepEqual(runWrapper(profile, log, "sh", "-c", script, "sh", "two words", ""), { status: 3, stdout: "", stderr: "" });
    assert.equal(readFileSync(log, "utf8"), "before\na b|of the user|2|two words|\nerror\n");
  });

  test(`the wrapper starts the program after a profile with an error, and makes the log, with ${shell}`, options, () => {
    const log = join(f.root, "new.log");
    // With "noclobber", zsh refuses to append to a file that does not exist.
    assert.equal(runWrapper("set -o noclobber; set -a; no-such-program; false\n", log, "sh", "-c", 'echo "$log"').status, 0);
    assert.equal(readFileSync(log, "utf8"), "of the user\n");
  });

  test(`the wrapper fails without a log that it can open, and does not start the program, with ${shell}`, options, () => {
    const started = join(f.root, "started");
    const { status, stderr } = runWrapper(`touch '${started}'\n`, join(f.root, "none/a.log"), "touch", started);
    assert.notEqual(status, 0, "launchd starts only a service again that failed");
    assert.match(stderr, /none\/a\.log/);
    assert.ok(!existsSync(started));
  });
}
