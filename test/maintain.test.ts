import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

const PROJECT = join(import.meta.dirname, "..");
const ADDRESS = "http://127.0.0.1:4680";
/** The real programs that the script can use. All others are fakes or missing, so no test can reach the real services. */
const TOOLS = ["sh", "awk", "basename", "cat", "date", "dirname", "git", "grep", "head", "id", "ls", "mkdir", "readlink", "rm", "sed", "tail", "tr", "wc"];

/** Each fake writes its call to $S/calls, and reads from the files in $S what it must do. */
const FAKES: Record<string, string> = {
  uname: 'if [ -f "$S/mac" ]; then echo Darwin; else echo Linux; fi',
  sleep: "",
  curl: '[ ! -f "$S/silent" ]',
  make: 'echo "make $*" >>"$S/calls"; [ ! -f "$S/build-fails" ] || exit 2; echo v2 >"$S/version"',
  systemctl: `
shift
case $1 in
  cat) [ -f "$S/systemd" ] ;;
  show-environment) [ -f "$S/bus" ] ;;
  is-active) if [ "$2" = --quiet ]; then shift; [ ! -f "$S/broken-$2" ]; else echo active; fi ;;
  restart) echo "systemctl $*" >>"$S/calls"; name=\${2%.service}; [ -f "$S/broken-$2" ] || orc "\${name#orc-}" >"$S/journal-$name" ;;
esac`,
  // The arguments are --user -u <unit> --since @<time> and the format.
  journalctl: 'echo "journalctl $*" >>"$S/journalctl"; cat "$S/journal-$3" 2>/dev/null || :',
  launchctl: `
service=\${2##*/orc-}
case $1 in
  print) [ -f "$S/launchd" ] && printf 'gui/1/orc = {\\n\\tstate = running\\n\\t\\tstate = 0\\n}\\n' ;;
  kickstart) echo "launchctl $1 $2 \${3##*/}" >>"$S/calls"; name=\${3##*/orc-}; orc "$name" >>"$ORC_HOME/logs/$name.log" || : ;;
esac`,
  tmux: `
[ "$1 $2" = "-L orcd" ] || exit 9
shift 2
name=\${3#=}
case $1 in
  has-session) [ -f "$S/session-$name" ] ;;
  list-panes) echo 99999999 ;;
  kill-session) echo "tmux $1 $name" >>"$S/calls"; rm "$S/session-$name" ;;
  new-session)
    [ "$2 $3 $5" = "-d -s -c" ] || exit 9
    echo "tmux $1 $4" >>"$S/calls"
    if sh -c "$7"; then : >"$S/session-$4"; fi ;;
esac`,
};

const ORC = `#!/bin/sh
case $* in
  --version) cat "$S/version" ;;
  ls) cat "$S/ls" ;;
  'web-token --status') echo 'The page has no login' ;;
  web-token) echo "orc $*" >>"$S/calls"; [ ! -f "$S/no-change" ] || { echo 'orc: nothing was changed' >&2; exit 1; } ;;
  daemon) [ ! -f "$S/broken-daemon" ] || { echo 'orc: broken'; exit 1; }; echo '2026-12-31T00:00:00Z daemon started' ;;
  web) [ ! -f "$S/broken-web" ] || { echo 'orc: broken'; exit 1; }; echo '${ADDRESS}' ;;
  'service install')
    echo "orc $*" >>"$S/calls"
    for name in daemon web; do
      if [ -f "$S/mac" ]; then orc $name >>"$ORC_HOME/logs/$name.log"; else orc $name >"$S/journal-orc-$name"; fi
    done ;;
  'lead restart '*)
    echo "orc $*" >>"$S/calls"
    if [ -f "$S/refuse-$3" ]; then cat "$S/refuse-$3" >&2; exit 1; fi
    echo "restarted $3/lead (continues the conversation)" ;;
  *) exit 9 ;;
esac
`;

let root: string;
let clone: string;
let state: string;
let home: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "orc maintain-")));
  [clone, state, home] = [join(root, "the clone"), join(root, "state"), join(root, "a home")];
  const bin = join(root, "bin");
  for (const directory of [bin, state, join(home, "domains"), join(home, "logs"), join(clone, "scripts"), join(clone, "dist")]) mkdirSync(directory, { recursive: true });
  for (const tool of TOOLS) symlinkSync(execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim(), join(bin, tool));
  for (const [name, text] of Object.entries(FAKES)) writeFileSync(join(bin, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  writeFileSync(join(clone, "dist/cli.js"), ORC, { mode: 0o755 });
  symlinkSync("../the clone/dist/cli.js", join(bin, "orc"));
  cpSync(join(PROJECT, "scripts/maintain.sh"), join(clone, "scripts/maintain.sh"));
  env = { HOME: root, ORC_HOME: home, PATH: bin, S: state, MAKE: "make" };
  set("version", "v1\n");
  leads({ ai: "done", bi: "waiting (idle)", web: "done (1 task)" });
});

afterEach(() => rmSync(root, { recursive: true }));

const set = (name: string, text = "") => writeFileSync(join(state, name), text);
const calls = () => (existsSync(join(state, "calls")) ? readFileSync(join(state, "calls"), "utf8").trim().split("\n") : []);

function leads(status: Record<string, string>): void {
  const rows = Object.entries(status).map(([name, text]) => `${name}/lead  -     -            ${text}  2h`);
  set("ls", ["SESSION   REPO  BRANCH       STATUS  AGE", ...rows, "web/task  app   orc/web/task done    1h", ""].join("\n"));
  for (const name of Object.keys(status)) writeFileSync(join(home, "domains", `${name}.yaml`), "");
}

function maintain(target: string, more: NodeJS.ProcessEnv = {}) {
  const { status, stdout, stderr } = spawnSync(join(clone, "scripts/maintain.sh"), [target], { cwd: root, env: { ...env, ...more }, encoding: "utf8" });
  return { status, stdout, stderr };
}

function passes(target: string, more?: NodeJS.ProcessEnv): string {
  const { status, stdout, stderr } = maintain(target, more);
  assert.equal(status, 0, stdout + stderr);
  if (target !== "beta-update") assert.equal(stderr, ""); // git prints its progress there.
  return stdout;
}

function fails(target: string, message: RegExp, more?: NodeJS.ProcessEnv): string {
  const { status, stdout, stderr } = maintain(target, more);
  assert.equal(status, 1, stdout + stderr);
  assert.match(stderr, message);
  return stdout + stderr;
}

/** Makes the way that the services run, with both services on. */
function run(way: "systemd" | "launchd" | "tmux"): void {
  if (way === "tmux") for (const name of ["daemon", "web"]) set(`session-${name}`);
  else set(way);
  if (way === "launchd") set("mac");
  // The old lines must not count as the start of the new process.
  for (const [name, line] of [["daemon", "daemon started"], ["web", ADDRESS]]) writeFileSync(join(home, "logs", `${name}.log`), `${line}\n`);
}

const LEADS = ["ai", "bi", "web"].map((name) => `orc lead restart ${name}`);

test("make help has each target of the Makefile one time, and nothing else", () => {
  const makefile = readFileSync(join(PROJECT, "Makefile"), "utf8");
  const phony = [...makefile.matchAll(/^\.PHONY: (.*)$/gm)].flatMap(([, names = ""]) => names.split(" "));
  const listed = [...passes("help").matchAll(/^ {2}make (\S+)/gm)].map(([, name]) => name);
  assert.deepEqual(listed.sort(), [...phony, "node_modules"].sort());
  // make runs a line with this word also for "make -n".
  assert.doesNotMatch(makefile, /^\t.*\$[({]MAKE[)}]/m);
});

test("systemd: a restart of both services, then the leads", () => {
  run("systemd");
  const output = passes("restart");
  assert.deepEqual(calls(), ["systemctl restart orc-daemon.service", "systemctl restart orc-web.service", ...LEADS]);
  assert.match(output, /^Restarting orc-daemon orc-web with systemd\n {2}orc-daemon {2}runs\n {2}orc-web {5}answers at http:\/\/127\.0\.0\.1:4680\n/);
  assert.match(output, /\nRestarted: ai bi web\n$/);
  // Only the lines since the restart count.
  assert.match(readFileSync(join(state, "journalctl"), "utf8"), /-u orc-web --since @\d+ /);
});

test("web-token sets the password and restarts only the page", () => {
  run("systemd");
  assert.match(passes("web-token"), /Restarting orc-web with systemd\n {2}orc-web {5}answers at/);
  assert.deepEqual(calls(), ["orc web-token", "systemctl restart orc-web.service"]);
  rmSync(join(state, "calls"));
  set("no-change");
  fails("web-token", /^orc: nothing was changed\n$/);
  assert.deepEqual(calls(), ["orc web-token"]);
});

test("web-token without a service says how to start the page, and is no error", () => {
  set("bus");
  assert.match(passes("web-token"), /The page does not run as a service\..*Start them with:\n {2}orc service install\n$/);
  assert.deepEqual(calls(), ["orc web-token"]);
});

test("status says if the page has a login", () => {
  run("systemd");
  assert.match(passes("status"), /\nThe page has no login\nSESSION/);
});

test("macOS: a restart of one service with launchctl", () => {
  run("launchd");
  assert.match(passes("restart-web"), /with LaunchAgents\n {2}orc-web {5}answers at/);
  assert.deepEqual(calls(), ["launchctl kickstart -k orc-web"]);
  assert.match(passes("status"), /LaunchAgents:\n {2}orc-daemon {2}running\n {2}orc-web {5}running\n/);
});

test("tmux: a restart of both stops both first, and one restart leaves the other alone", () => {
  run("tmux");
  assert.match(passes("restart-services"), /with the tmux server orcd\n/);
  assert.deepEqual(calls(), ["tmux kill-session daemon", "tmux kill-session web", "tmux new-session daemon", "tmux new-session web"]);
  rmSync(join(state, "calls"));
  passes("restart-daemon");
  assert.deepEqual(calls(), ["tmux kill-session daemon", "tmux new-session daemon"]);
});

test("tmux: a restart brings back a service that has ended", () => {
  run("tmux");
  rmSync(join(state, "session-web"));
  assert.match(passes("status"), /orc-daemon {2}running\n {2}orc-web {5}not running\n/);
  passes("restart-web");
  assert.deepEqual(calls(), ["tmux new-session web"]);
});

test("without services, a restart names the commands that start them", () => {
  const text = fails("restart", /the services are not there/);
  assert.match(text, /tmux -L orcd new-session -d -s web "orc web >> '.*a home\/logs\/web\.log' 2>&1"/);
  set("bus");
  fails("restart-web", /Start them with:\n {2}orc service install\n$/);
  fails("logs", /the services are not there/);
  assert.match(passes("status"), /the services are not there[\s\S]*ai\/lead/);
  assert.deepEqual(calls(), []);
});

for (const way of ["systemd", "launchd", "tmux"] as const) {
  test(`${way}: a page that does not come back is an error with the place of its log, and no lead restarts`, () => {
    run(way);
    set("broken-web");
    set("broken-orc-web.service");
    const output = fails("restart", way === "systemd" ? /journalctl --user -u orc-web -n 30/ : /tail -n 30 '.*\/web\.log'/);
    assert.match(output, /No lead was restarted/);
    assert.doesNotMatch(output, /answers/);
    assert.equal(calls().some((call) => call.includes("lead")), false);
  });

  test(`${way}: a page with an address that does not answer is an error`, () => {
    run(way);
    set("silent");
    fails("restart-web", /the page does not answer after 30 s/);
  });
}

test("a daemon that does not come back is an error", () => {
  run("tmux");
  set("broken-daemon");
  fails("restart-daemon", /the daemon does not run after 30 s\. Read its log:\n {2}tail -n 30 '.*\/daemon\.log'/);
});

test("a log that the daemon has emptied since the restart still counts", () => {
  run("launchd");
  appendFileSync(join(home, "logs/web.log"), "old\n".repeat(50));
  const fake = join(root, "bin/launchctl");
  writeFileSync(fake, readFileSync(fake, "utf8").replace(">>\"$ORC_HOME/logs", ">\"$ORC_HOME/logs"));
  passes("restart-web");
});

test("a lead that refuses does not stop the others, and a lead that is off stays off", () => {
  leads({ ai: "done", bi: "working", off: "exited", web: "done" });
  set("refuse-bi", "warning: something else\norc: bi/lead is in the middle of a turn (wait until it is done)\n");
  const { status, stdout, stderr } = maintain("restart-leads");
  assert.equal(status, 1);
  assert.deepEqual(calls(), LEADS);
  assert.match(stdout, /Restarted: ai web\nDid not run, and stay off: off\n$/);
  assert.equal(stderr, "Not restarted:\n  bi: bi/lead is in the middle of a turn (wait until it is done)\nRun this later:\n  orc lead restart bi\n");
});

test("without a lead that runs, nothing restarts", () => {
  set("ls", "no sessions\n");
  assert.equal(passes("restart-leads"), "No lead runs.\n");
});

test("restart-lead takes one domain, and without it lists them", () => {
  passes("restart-lead", { DOMAIN: "web" });
  assert.deepEqual(calls(), ["orc lead restart web"]);
  fails("restart-lead", /the domain is missing.*: ai bi web\n$/);
});

test("an agent of orc can only look", () => {
  run("systemd");
  const agent = { ORC_DOMAIN: "web", DOMAIN: "web" };
  for (const target of ["web-token", "restart-web", "restart-daemon", "restart-services", "restart-leads", "restart-lead", "restart", "beta-update"]) {
    fails(target, /only the user can (restart|update|set) /, agent);
  }
  assert.deepEqual(calls(), []);
  assert.match(passes("status", agent), /^orc v1 in .*the clone\nThe services run with systemd:\n {2}orc-daemon {2}active\n/);
  passes("logs", agent);
  passes("help", agent);
});

/** Makes the clone a real one, with one commit that it does not have yet. */
function makeClone(): { git: (...args: string[]) => string; origin: string } {
  const origin = join(root, "origin");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, env: { ...env, PATH: process.env.PATH }, encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "-q", "-b", "main", origin);
  cpSync(join(clone, "scripts"), join(origin, "scripts"), { recursive: true });
  writeFileSync(join(origin, ".gitignore"), "dist\n");
  git("-C", origin, "add", ".");
  git("-C", origin, "commit", "-qm", "one");
  rmSync(join(clone, "scripts"), { recursive: true });
  git("clone", "-q", origin, join(root, "new"));
  cpSync(join(root, "new"), clone, { recursive: true });
  // The update replaces the script while it runs.
  writeFileSync(join(origin, "scripts/maintain.sh"), "#!/bin/sh\nexit 7\n");
  git("-C", origin, "commit", "-qam", "two");
  return { git, origin };
}

test("beta-update pulls, builds, installs the services and restarts the leads", () => {
  run("systemd");
  const { git, origin } = makeClone();
  const output = passes("beta-update");
  assert.deepEqual(calls(), ["make build", "orc service install", ...LEADS]);
  assert.equal(git("-C", clone, "rev-parse", "HEAD"), git("-C", origin, "rev-parse", "HEAD"));
  assert.match(output, /The services run v2 \(before: v1\)/);
});

test("beta-update with nothing to pull still does the rest", () => {
  run("systemd");
  const { git, origin } = makeClone();
  git("-C", origin, "reset", "-q", "--hard", "HEAD~1");
  passes("beta-update");
  assert.deepEqual(calls(), ["make build", "orc service install", ...LEADS]);
});

test("beta-update without systemd starts both in the tmux server again", () => {
  run("tmux");
  makeClone();
  passes("beta-update");
  assert.deepEqual(calls().slice(0, 5), ["make build", "tmux kill-session daemon", "tmux kill-session web", "tmux new-session daemon", "tmux new-session web"]);
});

test("beta-update changes nothing with local changes, without .git, with another orc or without services", () => {
  run("systemd");
  fails("beta-update", /is not a git clone\. Nothing was changed\. See docs\/runbook\.md, "Update orc from an archive"/);
  const { git } = makeClone();
  const head = git("-C", clone, "rev-parse", "HEAD");
  appendFileSync(join(clone, ".gitignore"), "mine\n");
  fails("beta-update", /has local changes\. Nothing was changed\.[\s\S]*M \.gitignore/);
  git("-C", clone, "checkout", "-q", ".gitignore");
  rmSync(join(state, "systemd"));
  fails("beta-update", /the services are not there/);
  set("systemd");
  // The starter from docs/agent-setup.md, for another directory.
  const other = join(root, "other orc");
  mkdirSync(join(other, "dist"), { recursive: true });
  rmSync(join(root, "bin/orc"));
  writeFileSync(join(root, "bin/orc"), `#!/bin/sh\nexec "/usr/bin/node" "${other}/dist/cli.js" "$@"\n`, { mode: 0o755 });
  assert.match(fails("beta-update", /Nothing was changed/), new RegExp(`orc on PATH uses ${other}, and not this directory`));
  assert.equal(git("-C", clone, "rev-parse", "HEAD"), head);
  assert.deepEqual(calls(), []);
});

test("beta-update stops after a build that fails, and says what runs", () => {
  run("systemd");
  makeClone();
  set("build-fails");
  fails("beta-update", /the build failed\. The services and the leads still run the old version \(v1, commit [0-9a-f]+\)/);
  assert.deepEqual(calls(), ["make build"]);
});

test("beta-update stops if git cannot go forward", () => {
  run("systemd");
  const { git } = makeClone();
  git("-C", clone, "commit", "-q", "--allow-empty", "-m", "mine");
  fails("beta-update", /git pull failed\. The files, the services and the leads are as before/);
  assert.deepEqual(calls(), []);
});
