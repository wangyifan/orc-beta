/**
 * The trial of orc on a Mac. It prints "ok" or "FAIL" for each step, and ends with 1 if a step failed.
 *
 * usage: node test/mac-trial.ts [--claude] [--keep] [--shell /bin/bash]
 *
 * Everything is in a new directory in /tmp and in this clone, which can also be an unpacked archive: the home of orc, the
 * tmux sockets, the LaunchAgents "orc-trial-daemon" and "orc-trial-web", the port and the cache of npm. At the end it
 * stops and deletes all of it, except `node_modules` and `dist` of the clone.
 *
 * Without --claude, a small program stands in for Claude Code, so the trial needs no login and uses no subscription.
 * With --claude, the real one runs, and you answer its questions about trust here. On a Mac, start this in a terminal at
 * the screen, because over SSH Claude Code cannot read its login. Claude Code then writes to
 * ~/.claude and ~/.claude.json. The trial deletes its transcripts, but the list of trusted folders keeps two entries.
 * It then writes the draft of the config itself, and skips the steps that need the invented answers of the stand-in.
 * --shell takes the place of your login shell for the services.
 * --keep does not delete the directory, for example to read the logs.
 *
 * On Linux, the services run without launchd, and the steps with `make` are left out, because `make restart` would find
 * the real systemd services there. This is only to check the trial itself.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { accessSync, appendFileSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { homedir, userInfo } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { ChatUpdate, ConfigDraftView, UsageView } from "../src/web/api.ts";

const OPTIONS = { claude: { type: "boolean" }, keep: { type: "boolean" }, shell: { type: "string" } } as const;
const { claude: isReal, keep, shell = userInfo().shell ?? "" } = parseArgs({ options: OPTIONS }).values;
const isMac = process.platform === "darwin";
const CLONE = join(import.meta.dirname, "..");
const CLI = join(CLONE, "dist/cli.js");
const CHILD = join(CLONE, "test/lock-child.ts");
const PREFIX = "orc-trial";
const ASSISTANT = "orc-config/lead";
const LEAD = "trial/lead";
const WORKER = "trial/hello";

// On a Mac, /tmp is a link to /private/tmp. The trial uses the short name on purpose, as a user would.
const root = mkdtempSync("/tmp/orc-trial-");
const realRoot = realpathSync(root);
const home = join(root, "home");
const bin = join(root, "bin");

let failures = 0;
class Skipped extends Error {}

/** Runs one step. The result of the action is a detail for the output. */
async function step(name: string, action: () => Promise<unknown> | unknown): Promise<boolean> {
  try {
    const detail = await action();
    console.log(`ok    ${name}${typeof detail === "string" && detail !== "" ? ` (${detail})` : ""}`);
    return true;
  } catch (error) {
    if (error instanceof Skipped) {
      console.log(`skip  ${name} (${error.message})`);
      return true;
    }
    failures++;
    console.log(`FAIL  ${name}\n      ${(error as Error).message.trim().replaceAll("\n", "\n      ")}`);
    return false;
  }
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** Runs a program and returns what it printed. The error of a failure has the end of the output. */
function run(program: string, ...args: string[]): string {
  try {
    return execFileSync(program, args, { cwd: CLONE, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 }).trim();
  } catch (error) {
    const { stdout = "", stderr = "", message } = error as { stdout?: string; stderr?: string; message: string };
    const output = `${stdout}${stderr}`.trim().split("\n").filter((line) => !line.trim().startsWith("✔"));
    // The end of the output can miss a failed test. Node names each one two times.
    const failed = new Set(output.map((line) => line.trim()).filter((line) => /^✖ .*\(.*ms\)$/.test(line)));
    const list = failed.size > 0 ? [`${failed.size} failed:`, ...failed, "", "The end of the output:"] : [];
    throw new Error(output.join("\n") === "" ? message : [...list, ...output.slice(-40)].join("\n"));
  }
}
const orc = (...args: string[]) => run(process.execPath, CLI, ...args);

async function waitFor<T>(what: string, seconds: number, look: () => Promise<T> | T): Promise<NonNullable<T>> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    let problem = "";
    try {
      const found = await look();
      if (found) return found;
    } catch (error) {
      problem = `: ${(error as Error).message}`;
    }
    if (Date.now() > deadline) throw new Error(`${what} did not come within ${seconds} s${problem}`);
    await sleep(300);
  }
}

/** Without a login, each later step with the real Claude Code would fail. */
function checkLogin(): void {
  run("claude", "--version");
  try {
    run("claude", "auth", "status");
  } catch (error) {
    const advice =
      isMac && process.env.SSH_CONNECTION
        ? "Claude Code cannot read its login over SSH, because the Keychain is closed there. Start the trial in a terminal at the screen of the Mac."
        : 'Claude Code has no login here. Run "claude auth login", then start the trial again.';
    throw new Error(`${advice}\nThe output of "claude auth status":\n${(error as Error).message}`);
  }
}

/** The state file of a session. */
function stateOf(name: string, domain = "trial"): { status?: string; reason?: string; created?: string } {
  const file = join(home, domain, "state", `${name}.json`);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}

/** After a turn, the status stays "done" and does not change to "idle". A lead gets a turn at its start if orc has a message for it. */
function isLeadReady(domain = "trial"): boolean {
  const { status, reason } = stateOf("lead", domain);
  return status === "done" || reason === "idle";
}

function prepareEnvironment(): void {
  // The trial can start in a session of orc or of Claude Code. Their variables would lead it to the real state.
  for (const name of Object.keys(process.env)) if (/^(ORC_|TMUX|CLAUDE|AI_AGENT$)/.test(name)) delete process.env[name];
  for (const name of ["bin", "tmux", "tmp", "shell", "agents"]) mkdirSync(join(root, name), { recursive: true });
  Object.assign(process.env, {
    ORC_HOME: home,
    TMUX_TMPDIR: join(root, "tmux"),
    TMPDIR: join(root, "tmp"),
    XDG_CACHE_HOME: join(root, "cache"),
    npm_config_cache: join(root, "npm"),
    npm_config_devdir: join(root, "node-gyp"),
    PATH: `${bin}:${process.env.PATH}`,
  });
  const starter = (name: string, file: string) => writeFileSync(join(bin, name), `#!/bin/sh\nexec '${process.execPath}' '${file}' "$@"\n`, { mode: 0o755 });
  starter("orc", CLI);
  if (isReal) return;
  starter("claude", join(CLONE, "test/fake-claude.ts"));
  process.env.CLAUDE_CONFIG_DIR = join(root, "claude"); // For the transcripts of the stand-in.
}

/** The services start through the shell of the user. These startup files run the real ones, and then add `bin`. */
function serviceEnvironment(): Record<string, string> {
  const directory = join(root, "shell");
  const real = homedir();
  const last = `PATH='${bin}':"$PATH"\n${isReal ? "" : `export CLAUDE_CONFIG_DIR='${process.env.CLAUDE_CONFIG_DIR}'\n`}`;
  for (const file of [".zshenv", ".zprofile", ".zshrc", ".zlogin"]) {
    writeFileSync(join(directory, file), `[ -f '${real}/${file}' ] && . '${real}/${file}'\n${file === ".zlogin" ? last : ""}`);
  }
  const profiles = [".bash_profile", ".bash_login", ".profile"].map((file) => `'${real}/${file}'`).join(" ");
  writeFileSync(join(directory, ".bash_profile"), `export HOME='${real}'\nfor f in ${profiles}; do [ -f "$f" ] && . "$f" && break; done\n${last}`);
  return { TMUX_TMPDIR: join(root, "tmux"), ...(basename(shell) === "zsh" ? { ZDOTDIR: directory } : { HOME: directory }) };
}

/** Starts and removes the two services. On Linux, the same wrapper runs without launchd. */
async function makeServices() {
  const env = serviceEnvironment();
  if (isMac) {
    const { installAgents, removeAgents } = (await import(join(CLONE, "dist/launchd.js"))) as typeof import("../src/launchd.ts");
    const { loadConfig, orcHome } = (await import(join(CLONE, "dist/config.js"))) as typeof import("../src/config.ts");
    const { runProcess } = (await import(join(CLONE, "dist/process.js"))) as typeof import("../src/process.ts");
    const { Tmux } = (await import(join(CLONE, "dist/tmux.js"))) as typeof import("../src/tmux.ts");
    const context = () => ({ config: loadConfig(orcHome()), tmux: new Tmux(), env: process.env, print: () => {}, warn: (line: string) => console.log(`      warning: ${line}`) });
    const options = { prefix: PREFIX, directory: join(root, "agents"), shell, env };
    const target = (command: string) => `gui/${process.getuid?.()}/${PREFIX}-${command}`;
    return {
      install: () => installAgents(context(), runProcess, options),
      remove: () => removeAgents(context(), runProcess, options),
      pidOf: (command: string) => Number(/^\s*pid = (\d+)/m.exec(run("launchctl", "print", target(command)))?.[1] ?? 0),
    };
  }
  const children = new Map<string, ReturnType<typeof spawn>>();
  let isRemoved = false;
  const start = (command: string) => {
    const args = [join(home, "logs", `${command}.log`), process.execPath, CLI, command];
    const child = spawn(join(CLONE, "scripts/service-macos.sh"), args, { env: { ...process.env, ...env, SHELL: shell }, stdio: "ignore", detached: true });
    children.set(command, child);
    child.on("exit", (code) => !isRemoved && code !== 0 && setTimeout(start, 1000, command));
  };
  return {
    install: async () => (mkdirSync(join(home, "logs"), { recursive: true }), ["daemon", "web"].forEach(start)),
    remove: async () => {
      isRemoved = true;
      await Promise.all([...children.values()].map((child) => (child.kill(), child.exitCode ?? child.signalCode ?? once(child, "exit"))));
    },
    pidOf: (command: string) => children.get(command)?.pid ?? 0,
  };
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}

/** With the real Claude Code, only the person at the terminal answers a question about trust. */
async function answerTrust(session: string): Promise<void> {
  if (!isReal) return;
  const name = session.split("/")[1] ?? "";
  await waitFor(`the first status of ${session}`, 60, () => stateOf(name).status !== "starting" || run("tmux", "-L", "orc-trial", "capture-pane", "-p", "-t", `=${name}:`).includes("trust"));
  await sleep(1000);
  let dialog = "";
  try {
    dialog = orc("approve", session);
  } catch {
    return; // Claude Code knows this folder already.
  }
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await terminal.question(`\n${dialog}\n\nYour answer for ${session} (a number): `);
  terminal.close();
  orc("approve", session, answer.trim());
}

async function checkLocks(): Promise<string> {
  const { tryLock, isLocked } = (await import(join(CLONE, "dist/lock.js"))) as typeof import("../src/lock.ts");
  const directory = join(root, "locks");
  mkdirSync(directory);
  const start = (...args: string[]) => spawn(process.execPath, [CHILD, ...args], { stdio: ["ignore", "pipe", "inherit"] });
  const codes = await Promise.all(Array.from({ length: 8 }, () => start("fight", directory, "50")).map(async (child) => (await once(child, "exit"))[0]));
  check(codes.every((code) => code === 0), `two processes had the lock at the same time, or a process failed: ${codes}`);
  check(readFileSync(join(directory, "rounds"), "utf8").length === 400, "a round is missing");
  for (let i = 0; i < 20; i++) {
    const child = start("hold", directory);
    await once(child.stdout, "data");
    check(await isLocked(directory, "fight"), "the lock of another process is not visible");
    check(!(await tryLock(directory, "fight")), "two processes have the lock");
    child.kill("SIGKILL");
    await once(child, "exit");
    const unlock = await tryLock(directory, "fight");
    check(unlock, "the lock is still there after kill -9");
    await unlock();
  }
  const before = performance.now();
  for (let i = 0; i < 1000; i++) await (await tryLock(directory, "time"))?.();
  return `8 processes, 400 rounds, 20 times kill -9, ${Math.round(performance.now() - before)} µs for each lock`;
}

/** The start of a normal setup. Two calls at the same time are the hardest case for "never write over a file". */
async function checkInit(port: number): Promise<string> {
  const files = ["config.yaml", "domains/orc-config.yaml"].map((file) => join(home, file));
  const init = async () => {
    const child = spawn(process.execPath, [CLI, "init"], { stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    check((await once(child, "close"))[0] === 0, "orc init failed");
    return output;
  };
  const count = (output: string, word: string) => output.split("\n").filter((line) => line.startsWith(word)).length;
  const both = (await Promise.all([init(), init()])).join("");
  check(count(both, "wrote") === 2 && count(both, "was there") === 2, `two calls at the same time must write each file one time:\n${both}`);
  const look = () => files.map((file) => [readFileSync(file, "utf8"), statSync(file).ino, statSync(file).mtimeMs].join()).join();
  const before = look();
  const again = await init();
  check(count(again, "was there") === 2 && look() === before, `another call must change nothing:\n${again}`);

  check(again.includes("The page has no login") && !existsSync(join(home, "web-token")), `a new installation has a token, or orc init does not say that there is none:\n${again}`);
  check(orc("config", "check").includes("has no problem"), "orc config check finds a problem");
  check(orc("persona", "show", "orc-config").includes(`- orc: ${realpathSync.native(CLONE)}\n`), "the persona of orc-assistant does not name the directory of orc");
  appendFileSync(join(home, "config.yaml"), `web: {port: ${port}}\n`);
  return "also two times at the same time, and again";
}

/** Writes a draft with a new domain, as orc-assistant does after "Add a lead for ~/projects/shop". The user approves it on the page. */
async function addDomain(page: Page): Promise<string> {
  const repo = join(root, "Repo");
  mkdirSync(repo);
  run("git", "-C", repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "file.txt"), "base\n");
  run("git", "-C", repo, "add", ".");
  run("git", "-C", repo, "-c", "user.name=trial", "-c", "user.email=trial@example.com", "commit", "-qm", "base");
  // Another spelling of the same directory, if the disk ignores the case.
  const spelling = existsSync(join(root, "rEPO")) ? join(root, "rEPO") : repo;
  const domain = `name: trial\nrepos: {app: ${spelling}}\nmax_workers: 2\n`;
  const draft = join(home, "orc-config/draft");
  const script = join(root, "draft.sh");
  const write = (file: string, text: string) => `cat > '${draft}/${file}' <<'END'\n${text}END\n`;
  writeFileSync(
    script,
    `set -e\norc config draft\n${write("domains/trial.yaml", domain)}${write("personas/trial.md", '---\ngoal: "Try orc."\n---\n')}${write("message.txt", "Add the lead trial\n")}orc config check\norc config diff\n`,
  );
  if (isReal) run("sh", script);
  else {
    check(spawnSync(process.execPath, [CLI, "lead", "start", "orc-config"]).status === 0, "orc-assistant does not start");
    await waitFor("orc-assistant", 15, () => isLeadReady("orc-config"));
    orc("send", ASSISTANT, `run: sh ${script}`);
  }
  const { id, problems, effects } = await waitFor("the draft on the page", 20, async () => {
    const view = (await page.get("api/config").then((response) => response.json())) as ConfigDraftView | null;
    return view?.message && view.files.length === 2 ? view : undefined;
  });
  check(problems.length === 0 && effects?.startLeads.join() === "trial", `the draft is wrong: ${JSON.stringify({ problems, effects })}`);
  check(!existsSync(join(home, "domains/trial.yaml")), "the draft is live before the approval");
  await page.post("config", { action: "approve", id });
  check(readFileSync(join(home, "domains/trial.yaml"), "utf8") === domain, "the domain is not live after the approval");
  check(!existsSync(draft), "the draft is still there");
  const history = run("git", "--git-dir", join(home, "config.git"), "log", "--format=%s");
  check(history.startsWith("Add the lead trial\n"), `the history of the config is wrong: ${history}`);
  return isReal ? "written by the trial, approved on the page" : "orc-assistant wrote the draft, and the page approved it";
}

async function runTask(): Promise<string> {
  const task = join(realRoot, "task.md");
  writeFileSync(task, 'Answer with the one word "pong". Do not use a tool.\n');
  const command = `orc new trial hello --prompt ${task}`;
  orc("send", LEAD, isReal ? `Run this command one time, and nothing else: ${command}` : `run: ${command}`);
  await waitFor("the state file of the worker", isReal ? 120 : 20, () => stateOf("hello").status);
  await answerTrust(WORKER);
  await waitFor("the end of the task", isReal ? 180 : 20, () => stateOf("hello").status === "done");
  if (isReal) {
    check(/pong/i.test(orc("read", WORKER)), "orc read does not show the answer of the worker");
    await waitFor("the answer of the lead", 180, () => orc("read", LEAD).length > 0);
    return "the lead started the worker, and orc read found both transcripts";
  }
  // The daemon looks at the messages once a second.
  await waitFor("the message to the lead", 20, () => /^lead: .*trial\/hello is done/m.test(readFileSync(join(home, "prompts.log"), "utf8")));
  return "the lead started the worker, and got its report from the daemon";
}

/** The page of a user who is logged in. */
interface Page {
  cookie: string;
  get(path: string): Promise<Response>;
  /** Runs an action, as a button does. */
  post(action: string, input: object): Promise<void>;
  /** Waits for an event of the page with data that `find` accepts. */
  event<T, R>(name: string, query: Record<string, string>, find: (data: T) => R | undefined): Promise<R>;
}

/** A new installation has no login. Only a page at a name of this computer can use it. */
async function checkOpenPage(url: string): Promise<void> {
  const status = (path: string, headers: Record<string, string> = {}) =>
    new Promise<number>((resolve, reject) => request(`${url}${path}`, { headers }, (response) => resolve(response.resume().statusCode ?? 0)).on("error", reject).end());
  check((await status("")) === 200 && (await status("api/proposals")) === 200, "the page needs a login");
  const others: Record<string, string>[] = [{ host: "evil.example" }, { "sec-fetch-site": "cross-site" }, { origin: "http://evil.example" }];
  for (const headers of others) {
    check((await status("api/proposals", headers)) === 403, `another website can use the page: ${JSON.stringify(headers)}`);
  }
}

/** Presses Enter for a random token, in a terminal as the user does. */
async function addToken(url: string): Promise<string> {
  const { spawn: openPty } = (await import("node-pty")) as typeof import("node-pty");
  // On Linux, the target would find the real services. The page also sees the token without a restart.
  const [program, args] = isMac ? ["make", ["web-token"]] : [process.execPath, [CLI, "web-token"]];
  const terminal = openPty(program, args, { name: "xterm-256color", cols: 200, cwd: CLONE, env: { ...process.env, ORC_TRIAL_PREFIX: PREFIX } });
  let output = "";
  let code: number | undefined;
  terminal.onData((data) => (output += data));
  terminal.onExit(({ exitCode }) => (code = exitCode));
  await waitFor("the question for the password", 15, () => output.includes("press Enter for a random one: "));
  terminal.write("\r");
  await waitFor("the end of web-token", 60, () => code !== undefined);
  check(code === 0, output);
  const file = join(home, "web-token");
  const { mode, size } = statSync(file);
  check((mode & 0o777) === 0o600 && size === 49, `the token has the mode ${(mode & 0o777).toString(8)} and ${size} bytes`);
  check(output.includes(readFileSync(file, "utf8").trim()), "the terminal does not show the random token");
  check((await fetch(`${url}api/proposals`)).status === 401, "the page has no login after make web-token");
  return isMac ? "with make web-token" : "with orc web-token, without a restart";
}

async function logIn(url: string): Promise<Page> {
  const send = (token: string) => fetch(`${url}login`, { method: "POST", body: new URLSearchParams({ token }), redirect: "manual" });
  check((await fetch(url, { redirect: "manual" })).status !== 200, "the page opens without a login");
  const wrong = await send("wrong");
  check(wrong.headers.get("location") === "/login?wrong" && !wrong.headers.has("set-cookie"), "the page takes a wrong token");
  const cookie = (await send(readFileSync(join(home, "web-token"), "utf8"))).headers.get("set-cookie")?.split(";")[0] ?? "";
  const get = (path: string) => fetch(`${url}${path}`, { headers: { cookie }, redirect: "manual" });
  check((await get("")).status === 200, "the page does not open with a login");
  return {
    cookie,
    get,
    post: async (action, input) => {
      const response = await fetch(`${url}api/${action}`, { method: "POST", headers: { cookie, origin: url.slice(0, -1) }, body: JSON.stringify(input) });
      check(response.ok, `${action}: ${await response.text()}`);
    },
    event: async (name, query, find) => {
      const seconds = 15;
      try {
        const { body } = await fetch(`${url}api/events?${new URLSearchParams(query)}`, { headers: { cookie }, signal: AbortSignal.timeout(seconds * 1000) });
        let text = "";
        for await (const chunk of body!.pipeThrough(new TextDecoderStream())) {
          const events = (text += chunk).split("\n\n");
          text = events.pop() ?? "";
          for (const event of events) {
            const data = event.startsWith(`event: ${name}\n`) ? find(JSON.parse(event.slice(event.indexOf("data: ") + 6))) : undefined;
            if (data !== undefined) return data;
          }
        }
      } catch (error) {
        if ((error as Error).name !== "TimeoutError") throw error;
      }
      throw new Error(`the page got no such event "${name}" within ${seconds} s`);
    },
  };
}

/** A picture in an answer: orc copies the file, and the page shows the copy. */
async function checkPicture(page: Page): Promise<void> {
  // The start of a PNG with 3 x 4 pixels. orc reads no more of it.
  const content = Buffer.from("89504e470d0a1a0a0000000d494844520000000300000004", "hex");
  const file = join(root, "tmp/a picture.png");
  writeFileSync(file, content);
  orc("send", LEAD, `run: echo '![The page](<${file}>)'`);
  const picture = await page.event("chat", { session: LEAD }, ({ rows }: ChatUpdate) => {
    for (const row of rows) if (row.kind === "answer" && row.pictures) return Object.values(row.pictures)[0];
    return undefined;
  });
  check("url" in picture && picture.width === 3 && picture.height === 4, `the picture is wrong: ${JSON.stringify(picture)}`);
  rmSync(file);
  const copy = Buffer.from(await (await page.get(picture.url.slice(1))).arrayBuffer());
  check(copy.equals(content), "the copy of the picture has another content");
}

/** The stand-in reports 12% and 34% after each turn, and invents the account. */
async function checkUsage(page: Page): Promise<string> {
  const { windows, email } = await page.event("usage", {}, (view: UsageView | null) => (view?.windows.five_hour ? view : undefined));
  check(windows.five_hour?.used === 12 && windows.seven_day?.used === 34, `the page has other numbers: ${JSON.stringify(windows)}`);
  const file = join(home, "usage.json");
  check((statSync(file).mode & 0o777) === 0o600 && !readFileSync(file, "utf8").includes(email), "other users can read the file, or it has the email");
  return "from the status line to the page";
}

async function checkInterrupt(): Promise<void> {
  orc("send", LEAD, "hang");
  await waitFor("the turn of the lead", 5, () => stateOf("lead").status === "working");
  check(orc("interrupt", LEAD) === `stopped the turn of ${LEAD}`, "orc interrupt did not stop the turn, or left a text in the input box");
  check(stateOf("lead").reason === "idle", "the lead is not idle after the stop");
  check(orc("interrupt", LEAD).startsWith("no turn runs"), "a second call finds a turn");
}

async function checkPage(url: string, cookie: string): Promise<string> {
  const { Tmux } = (await import(join(CLONE, "dist/tmux.js"))) as typeof import("../src/tmux.ts");
  const { default: WebSocket } = (await import("ws")) as typeof import("ws");
  const socket = new WebSocket(`${url.replace("http", "ws")}api/terminal?${new URLSearchParams({ session: WORKER, cols: "90", rows: "30" })}`, { headers: { cookie, origin: url.slice(0, -1) } });
  let output = "";
  let problem = "";
  socket.on("message", (data) => (output += data)).on("close", (_, reason) => (problem = String(reason))).on("error", (error) => (problem = error.message));
  try {
    await waitFor(`the screen of the worker${problem}`, 10, () => (check(!problem, problem), output.includes("❯")));
    const tmux = new Tmux();
    check(!(await tmux.isAttached("trial", "hello")), "orc takes the terminal of the page for a terminal of the user");
    const { spawn: openPty } = (await import("node-pty")) as typeof import("node-pty");
    const own = openPty("tmux", ["-L", "orc-trial", "attach-session", "-t", "=hello"], { name: "xterm-256color", env: process.env });
    try {
      await waitFor("the terminal of the user", 5, () => tmux.isAttached("trial", "hello"));
    } finally {
      own.kill();
    }
    const control = () => readdirSync(join(home, "trial/state")).some((file) => file.startsWith("hello") && file.includes("control"));
    check(!control(), "the worker belongs to the user without a key");
    socket.send(JSON.stringify({ input: "x" }));
    await waitFor("the control after a key", 5, control);
    socket.send(JSON.stringify({ input: "\x7f" }));
  } finally {
    socket.close();
  }
  orc("release", WORKER);
  return "the terminal shows the worker, orc knows it from a terminal of the user, and a key takes the worker over";
}

/** Runs a maintenance target. The prefix keeps it away from the real LaunchAgents of the user. */
function maintain(target: string, env: NodeJS.ProcessEnv = {}, directory = CLONE) {
  if (!isMac) throw new Skipped("only on macOS");
  const { status, stdout, stderr } = spawnSync("make", [target], { cwd: directory, env: { ...process.env, ORC_TRIAL_PREFIX: PREFIX, ...env }, encoding: "utf8" });
  return { status, stdout, output: `${stdout}${stderr}` };
}

const TARGETS = { "restart-web": ["web"], "restart-daemon": ["daemon"], "restart-services": ["daemon", "web"] };

async function checkRestarts(pidOf: (command: string) => number): Promise<string> {
  const status = maintain("status");
  check(status.status === 0 && /LaunchAgents:\n {2}orc-daemon {2}running\n {2}orc-web {5}running\n/.test(status.stdout) && status.stdout.includes(LEAD), status.output);
  const times: string[] = [];
  for (const [target, restarted] of Object.entries(TARGETS)) {
    const before = { daemon: pidOf("daemon"), web: pidOf("web") };
    const start = Date.now();
    const { status, output } = maintain(target);
    check(status === 0, output);
    times.push(`${target} ${Math.round((Date.now() - start) / 1000)} s`);
    for (const [name, pid] of Object.entries(before)) {
      check((pidOf(name) !== pid) === restarted.includes(name), `${target}: the process of ${name} was ${pid} and is ${pidOf(name)}\n${output}`);
    }
  }
  return times.join(", ");
}

/** An agent of orc has ORC_DOMAIN in its environment. */
function checkAgentRefusal(pidOf: (command: string) => number): string {
  const look = () => [pidOf("daemon"), pidOf("web"), stateOf("lead").created].join();
  const before = look();
  const targets = [...Object.keys(TARGETS), "web-token", "restart-leads", "restart-lead", "restart", "beta-update"];
  for (const target of targets) {
    const { status, output } = maintain(target, { ORC_DOMAIN: "trial", DOMAIN: "trial" });
    check(status !== 0 && output.includes("only the user can"), `${target} did not refuse: ${output}`);
  }
  check(look() === before, "something was restarted");
  return `${targets.length} targets`;
}

async function checkLeadRestart(): Promise<void> {
  const { created } = stateOf("lead");
  const { status, output } = maintain("restart-leads");
  check(status === 0 && output.includes("Restarted: orc-config trial"), output);
  check(stateOf("lead").created !== created, "the lead is the old one");
  await waitFor("a lead that is ready", 15, isLeadReady);
}

/** `orc service install` has the real names, so an `orc` that refuses this command stands before the real one on PATH. */
function checkUpdate(): string {
  if (!isMac) throw new Skipped("only on macOS");
  if (!existsSync(join(CLONE, ".git"))) throw new Skipped("only in a git clone");
  const [origin, clone, first] = [join(root, "origin.git"), join(root, "update"), join(root, "update-bin")];
  run("git", "clone", "-q", "--bare", CLONE, origin);
  run("git", "clone", "-q", origin, clone);
  const git = (...args: string[]) => run("git", "-C", clone, "-c", "user.name=trial", "-c", "user.email=trial@example.com", ...args);
  git("commit", "-q", "--allow-empty", "-m", "new");
  git("push", "-q", "origin", "HEAD");
  const next = git("rev-parse", "HEAD");
  git("reset", "-q", "--hard", "HEAD~1");
  mkdirSync(first);
  const text = `#!/bin/sh\n# exec "node" "${clone}/dist/cli.js"\nif [ "$1" = service ]; then echo "orc: the trial stops here" >&2; exit 1; fi\nexec '${process.execPath}' '${CLI}' "$@"\n`;
  writeFileSync(join(first, "orc"), text, { mode: 0o755 });
  const { status, output } = maintain("beta-update", { PATH: `${first}:${process.env.PATH}` }, clone);
  check(status !== 0 && output.includes("the trial stops here") && output.includes("orc service install failed. The new version is built."), output);
  check(git("rev-parse", "HEAD") === next && existsSync(join(clone, "dist/cli.js")), `the clone is not new, or not built\n${output}`);
  return "the pull and the build, without orc service install";
}

/** Kills what the trial started and deletes its directory. */
async function cleanUp(services: { remove(): Promise<unknown> } | undefined): Promise<void> {
  if (services) await services.remove().catch(() => {});
  const sockets = join(root, "tmux", `tmux-${process.getuid?.()}`);
  for (const name of existsSync(sockets) ? readdirSync(sockets) : []) {
    try {
      run("tmux", "-L", name, "kill-server");
    } catch {
      // It has ended already.
    }
  }
  if (isReal) {
    const projects = join(homedir(), ".claude/projects");
    const mine = realRoot.replace(/[^a-zA-Z0-9]/g, "-");
    for (const name of existsSync(projects) ? readdirSync(projects) : []) {
      if (name.startsWith(mine)) rmSync(join(projects, name), { recursive: true });
    }
  }
  await sleep(1000);
  if (keep) console.log(`\nThe files are in ${root}. Delete them with: rm -rf ${root}`);
  else rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}

async function trial(): Promise<void> {
  prepareEnvironment();
  let services: Awaited<ReturnType<typeof makeServices>> | undefined;
  process.once("SIGINT", () => void cleanUp(services).then(() => process.exit(130)));
  try {
    const isReady = await step("programs", () => {
      const system = isMac ? `macOS ${run("sw_vers", "-productVersion")}` : "Linux";
      check(Number(process.versions.node.split(".")[0]) >= 24, `Node is ${process.version}, and orc needs 24`);
      check(["bash", "zsh"].includes(basename(shell)), `the login shell is ${shell}, and the services need bash or zsh`);
      accessSync(shell, constants.X_OK);
      if (isReal) checkLogin();
      return [system, process.arch, `Node ${process.version}`, run("tmux", "-V"), run("git", "--version"), run("make", "--version").split("\n")[0], shell].join(", ");
    });
    if (!isReady || !(await step("make build", () => void run("make", "build")))) return;
    await step("make test", () => /^. pass (\d+)$/m.exec(run("make", "test"))?.[0].slice(2));
    await step("the helper of node-pty can run", () => {
      if (!isMac) throw new Skipped("only on macOS");
      accessSync(join(CLONE, `node_modules/node-pty/prebuilds/darwin-${process.arch}/spawn-helper`), constants.X_OK);
    });
    await step("locks", checkLocks);
    await step("gitleaks", () => {
      run("scripts/gitleaks.sh", "install");
      return run(join(root, "cache/orc", readdirSync(join(root, "cache/orc"))[0] ?? "", "gitleaks"), "version");
    });

    const port = await freePort();
    const url = `http://127.0.0.1:${port}/`;
    if (!(await step("orc init", () => checkInit(port)))) return;
    services = await makeServices();
    const { install, remove, pidOf } = services;
    const isUp = await step(isMac ? "LaunchAgents start" : "services start (without launchd)", async () => {
      await install();
      await waitFor("the page", 30, async () => (await fetch(`${url}login`)).status === 200);
      await waitFor("the daemon", 30, () => readFileSync(join(home, "logs/daemon.log"), "utf8").includes("daemon started"));
    });
    if (!isUp) {
      for (const name of ["daemon", "web"]) {
        const log = join(home, "logs", `${name}.log`);
        console.log(`      ${name}.log: ${existsSync(log) ? readFileSync(log, "utf8").slice(-2000) : "missing"}`);
      }
      return;
    }
    let page: Page | undefined;
    await step("the page without a login", () => checkOpenPage(url));
    if (!(await step("a token adds a login", () => addToken(url)))) return;
    await step("login on the page", async () => void (page = await logIn(url)));
    if (!page || !(await step("a draft of the config adds a lead", () => addDomain(page!)))) return;
    await step("lead starts", async () => {
      const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, "lead", "start", "trial"], { encoding: "utf8" });
      check(status === 0 && stderr === "", `orc lead start: ${stderr || stdout}`); // It warns if it does not see the daemon.
      await answerTrust(LEAD);
      await waitFor("a lead that is ready", isReal ? 60 : 15, isLeadReady);
    });
    await step("lead gives a task to a worker", runTask);
    await step("page and terminal", () => checkPage(url, page!.cookie));
    const withStandIn = (action: () => Promise<string | void>) => () => {
      if (isReal) throw new Skipped("only with the stand-in");
      return action();
    };
    await step("the page shows a picture in an answer", withStandIn(() => checkPicture(page!)));
    await step("the page shows the usage limits", withStandIn(() => checkUsage(page!)));
    await step("orc interrupt stops a turn", withStandIn(checkInterrupt));
    await step("orc rm removes the worktree and the branch", () => {
      check(orc("rm", WORKER).includes("deleted"), "the branch is still there");
      check(!existsSync(join(home, "trial/worktrees/hello")), "the worktree is still there");
    });
    await step("make shows and restarts the services", () => checkRestarts(pidOf));
    await step("make refuses for an agent", () => checkAgentRefusal(pidOf));
    await step("make restarts the leads", withStandIn(checkLeadRestart));
    await step("make beta-update pulls and builds", checkUpdate);
    await step("a second daemon refuses to start", () => {
      let message = "";
      try {
        execFileSync(process.execPath, [CLI, "daemon"], { encoding: "utf8", stdio: "pipe", timeout: 5000 });
      } catch (error) {
        message = String((error as { stderr?: string }).stderr);
      }
      check(message.includes("the daemon already runs"), `expected a refusal, got: ${message}`);
    });
    await step("the daemon starts again after kill -9", async () => {
      const pid = await waitFor("the process of the daemon", 5, () => pidOf("daemon"));
      process.kill(pid, "SIGKILL");
      const before = Date.now();
      const next = await waitFor("a new daemon", 40, () => (pidOf("daemon") !== pid ? pidOf("daemon") : 0));
      await waitFor("its start", 20, () => readFileSync(join(home, "logs/daemon.log"), "utf8").split("daemon started").length > 2);
      check(next !== pid, "the process is the same");
      return `after ${Math.round((Date.now() - before) / 1000)} s`;
    });
    await step("the daemon starts the lead again", async () => {
      if (!isReal) {
        // The stand-in does not end this turn. The real lead can be in a turn too, because it just got the report of its worker.
        orc("send", LEAD, "hang");
        await waitFor("the turn of the lead", 5, () => stateOf("lead").status === "working");
      }
      // The daemon starts a lead at most once a minute. An older time saves the wait.
      const created = new Date(Date.now() - 120_000).toISOString();
      writeFileSync(join(home, "trial/state/lead.json"), JSON.stringify({ ...stateOf("lead"), created }));
      run("tmux", "-L", "orc-trial", "kill-server");
      await waitFor("a new lead", 30, () => stateOf("lead").created !== created);
      await answerTrust(LEAD);
      if (!isReal) {
        await waitFor("the message about the turn", 20, () => /^lead: .*ended in the middle of a turn/m.test(readFileSync(join(home, "prompts.log"), "utf8")));
      }
      await waitFor("a lead that is ready", isReal ? 60 : 15, isLeadReady);
      if (!isReal) return "it continued its conversation, and heard that its turn was not complete";
      // The tmux server now belongs to the service, so this shows if Claude Code can read its login there.
      // The daemon can write a message in the input box at the same time. `orc send` then refuses.
      await waitFor("a free input box", 30, () => orc("send", LEAD, "Answer with the one word: ping"));
      await waitFor("an answer from the lead of the service", 120, () => /\bping\b/i.test(orc("read", LEAD)));
      return "it can read the login of Claude Code";
    });
    await step("the services stop, and the lead runs on", async () => {
      await remove();
      await sleep(3000);
      const isDown = await fetch(`${url}login`).then(() => false, () => true);
      check(isDown, "the page still answers");
      check(run("tmux", "-L", "orc-trial", "list-sessions", "-F", "#{session_name}").split("\n").includes("lead"), "the lead ended with the service");
      check(readdirSync(join(root, "agents")).length === 0, "a file of a LaunchAgent is left");
    });
  } finally {
    await step("clean up", async () => {
      await cleanUp(services);
      check(keep || !existsSync(root), `${root} is still there`);
    });
  }
}

console.log(`Trial of orc in ${root}${isReal ? ", with the real Claude Code" : ""}. It takes some minutes.\n`);
await trial();
console.log(failures === 0 ? "\nAll steps passed." : `\n${failures} step(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
