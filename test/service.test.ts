import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { DAEMON_LOCK } from "../src/daemon-status.ts";
import { tryLock } from "../src/lock.ts";
import { runService, unitText } from "../src/service.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;
let calls: string[];
let answers: Record<string, { code?: number; stdout?: string; stderr?: string }>;

beforeEach(() => {
  f = new Fixture();
  calls = [];
  answers = { "systemctl is-active": { code: 3 }, "loginctl show-user": { stdout: "Linger=yes\n" } };
  f.env.XDG_CONFIG_HOME = f.root;
  mkdirSync(f.home, { recursive: true });
  writeFileSync(join(f.home, "web-token"), "a-long-test-token", { mode: 0o600 });
});

afterEach(() => f.dispose());

const units = () => join(f.root, "systemd/user");

function service(...args: string[]): Promise<string> {
  return f.run(
    (args, context) =>
      runService(args, context, async (program, args) => {
        const words = args.filter((word) => word !== "--user");
        calls.push([program, ...words].join(" "));
        return { code: 0, stdout: "", stderr: "", ...answers[`${program} ${words[0]}`] };
      }, "linux"),
    ...args,
  );
}

test("install writes both units and starts them, and remove takes them away", async () => {
  assert.match(await service("install"), /^started orc-daemon\.service and orc-web\.service/);
  const both = "orc-daemon.service orc-web.service";
  assert.deepEqual(calls.slice(1, 4), ["systemctl daemon-reload", `systemctl enable ${both}`, `systemctl restart ${both}`]);
  const unit = readFileSync(join(units(), "orc-daemon.service"), "utf8");
  assert.ok(unit.includes(`Environment="ORC_HOME=${f.home}"`));
  assert.match(unit, /^ExecStart="\/.*\/scripts\/service\.sh" "\/.*node" "\/.*\/cli\.js" "daemon"$/m);
  assert.match(unit, /^KillMode=process$/m);

  calls.length = 0;
  assert.equal(await service("remove"), "removed orc-daemon.service and orc-web.service");
  assert.deepEqual(calls, [`systemctl disable --now ${both}`, "systemctl daemon-reload"]);
  assert.deepEqual(readdirSync(units()), []);
  await assert.rejects(service("remove"), /the services are not installed/);
});

test("install refuses next to a daemon of a terminal, but not next to its own", async () => {
  const unlock = await tryLock(f.home, DAEMON_LOCK);
  await assert.rejects(service("install"), /a daemon runs outside of the service/);
  assert.ok(!existsSync(units()));
  answers["systemctl is-active"] = { code: 0 };
  assert.match(await service("install"), /^started/);
  await unlock?.();
});

test("install reports a missing token, a systemd error and a missing linger", async () => {
  answers["loginctl show-user"] = { stdout: "Linger=no\n" };
  assert.match(await service("install"), /warning: the services start at your first login, not at boot\. At your last logout they stop/);
  answers["systemctl enable"] = { code: 1, stderr: "no bus\n" };
  await assert.rejects(service("install"), /systemctl enable failed: no bus/);
  f.callerDomain = "web";
  await assert.rejects(service("install"), /only the user can change the services/);
  f.callerDomain = undefined;
  writeFileSync(join(f.home, "web-token"), "short");
  await assert.rejects(service("install"), /at least 8 characters/);
});

test("install works without a token, but not with an address that other computers can reach", async () => {
  rmSync(join(f.home, "web-token"));
  assert.match(await service("install"), /^started/);
  calls.length = 0;
  f.bind = ["127.0.0.1", "100.64.0.7"];
  await assert.rejects(service("install"), /the page has no login, .* 100\.64\.0\.7 .*make web-token/);
  assert.deepEqual(calls, []);
});

test("the text of a unit file does not change without a reason", () => {
  assert.equal(unitText("orc web UI", "/home/u/.orc", ["/orc/scripts/service.sh", "/bin/node", "/orc/dist/cli.js", "web"]), WEB_UNIT);
});

test("on macOS, the services are LaunchAgents", async () => {
  const refused = async (program: string, args: string[]) => {
    calls.push([program, ...args].join(" "));
    return { code: 113, stdout: "", stderr: "" };
  };
  const install = f.run((args, context) => runService(args, context, refused, "darwin"), "install");
  await assert.rejects(install, /logged in at the screen|need bash or zsh/);
  assert.ok(calls.every((call) => call.startsWith("launchctl print gui/")));
});

test("a unit file quotes the characters that systemd replaces", () => {
  const text = unitText("d", "/a b/%h", ["/x/$y", 'q"\\']);
  assert.ok(text.includes('Environment="ORC_HOME=/a b/%%h"'));
  assert.ok(text.includes('ExecStart="/x/$$y" "q\\"\\\\"'));
});

test("the wrapper gives the program the environment of the shell, and hides what the startup files print", () => {
  writeFileSync(join(f.root, ".bashrc"), "echo noise; echo noise >&2; export FROM_RC='a b'\n");
  const wrapper = join(import.meta.dirname, "../scripts/service.sh");
  const env = { PATH: process.env.PATH, HOME: f.root, SHELL: "/bin/bash" };
  const script = 'echo "$FROM_RC|$1|$$"; exit 3';
  assert.throws(
    () => execFileSync(wrapper, ["sh", "-c", script, "sh", "two words"], { env, encoding: "utf8", stdio: "pipe" }),
    ({ status, stdout, stderr }) => status === 3 && /^a b\|two words\|\d+\n$/.test(stdout) && stderr === "",
  );
});

const WEB_UNIT = `# Written by "orc service install". Run it again after an update of orc or Node.
[Unit]
Description=orc web UI
# Try again for as long as it takes, for example until Tailscale has its address after a boot.
StartLimitIntervalSec=0

[Service]
Environment="ORC_HOME=/home/u/.orc"
ExecStart="/orc/scripts/service.sh" "/bin/node" "/orc/dist/cli.js" "web"
Restart=on-failure
RestartSec=5
# The tmux servers with the agents can be children of this service. Only the main process stops with it.
KillMode=process
OOMPolicy=continue

[Install]
WantedBy=default.target
`;
