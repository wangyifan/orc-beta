import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import timers, { setTimeout as sleep } from "node:timers/promises";
import { tick } from "../src/daemon.ts";
import { runLead } from "../src/lead.ts";
import { pingText, runNotify } from "../src/notify.ts";
import { type Activity, sessionFiles, updateActivity } from "../src/state.ts";
import { Heard } from "../src/web/heard.ts";
import { accountScreen } from "./fake-account.ts";
import { FakeTui } from "./fake-tui.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;
let slack: Server;
let texts: string[];
/** The next answers of Slack. A number is a status code, a string is an error with status 200. */
let answers: (number | string)[];

beforeEach(async () => {
  f = new Fixture();
  texts = [];
  answers = [];
  slack = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const answer = answers.shift();
      if (typeof answer === "number") return response.writeHead(answer).end();
      if (answer !== undefined) return response.end(JSON.stringify({ ok: false, error: answer }));
      assert.deepEqual([request.url, request.headers.authorization], ["/chat.postMessage", "Bearer secret"]);
      const { channel, text } = JSON.parse(body);
      assert.equal(channel, "U1");
      texts.push(text);
      return response.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => slack.listen(0, "127.0.0.1", resolve));
  Object.assign(f.env, { SLACK_API_URL: `http://127.0.0.1:${(slack.address() as AddressInfo).port}`, BOT_TOKEN: "secret" });
  Object.assign(f.domains.web!, { slack: { channel: "U1", tokenEnv: "BOT_TOKEN" } });
  await f.startWorker();
});

afterEach(async () => {
  mock.restoreAll();
  syncBuiltinESMExports();
  await new Promise((resolve) => slack.close(resolve));
  f.dispose();
});

const change = (activity: Activity) => updateActivity(sessionFiles(f.home, "web", "t").state, activity);

/** From now on, orc makes no pause in this test. Returns the lengths of the pauses. */
function skipPauses(): number[] {
  const pauses: number[] = [];
  mock.method(timers, "setTimeout", async (ms: number) => void pauses.push(ms));
  syncBuiltinESMExports();
  return pauses;
}

test("the text names the session, the reason and the message", () => {
  const cases: [Activity, string][] = [
    [{ status: "waiting", reason: "permission", message: "Bash: a && b > c" }, "*web/t* needs permission\nBash: a &amp;&amp; b &gt; c"],
    [{ status: "waiting", reason: "input", message: "<!channel>?" }, "*web/t* has a question\n&lt;!channel&gt;?"],
    [{ status: "waiting", reason: "error", message: "API Error" }, "*web/t* stopped with an error\nAPI Error"],
    [{ status: "done" }, "*web/t* is done"],
  ];
  for (const [activity, text] of cases) assert.equal(pingText("web/t", activity), `${text}\n\`orc attach web/t\``);
});

test("a ping about a lead has the display name, and cannot make a link or a mention with it", async () => {
  await f.run(runLead, "start", "web");
  updateActivity(sessionFiles(f.home, "web", "lead").state, { status: "done", message: "ok" });
  change({ status: "done" });
  await f.run(runNotify, "web/lead");
  const text = "is done\nok\n`orc attach web/lead`";
  assert.equal(texts.pop(), `*web/lead* ${text}`);
  for (const [name, shown] of [["Shop AI", "Shop AI"], ["<!channel> & <https://x.y|z>", "&lt;!channel&gt; &amp; &lt;https://x.y|z&gt;"]] as const) {
    f.domains.web!.displayName = name;
    assert.equal(await f.run(runNotify, "web/lead"), "sent a ping about web/lead");
    assert.equal(texts.pop(), `*${shown}* ${text}`);
    await f.run(runNotify, "web/t");
    assert.equal(texts.pop(), "*web/t* is done\n`orc attach web/t`");
  }
});

test("a ping for a change is sent only while that change is current", async () => {
  const first = change({ status: "waiting", reason: "permission", message: "Bash: ls" });
  await f.run(runNotify, "web/t", "--changed", first?.changed ?? "");
  assert.equal(texts.length, 1);
  await sleep(2); // The next change needs another timestamp.
  change({ status: "working" });
  assert.equal(await f.run(runNotify, "web/t", "--changed", first?.changed ?? ""), "");
  assert.equal(texts.length, 1);
});

test("tries again once, and reports the error", async () => {
  const pauses = skipPauses();
  answers = [500];
  assert.match(await f.run(runNotify, "t"), /sent a ping about web\/t/);
  answers = [500, 503];
  await assert.rejects(f.run(runNotify, "t"), { message: "Slack answered 503" });
  answers = ["not_in_channel", "not_in_channel"];
  await assert.rejects(f.run(runNotify, "t"), { message: "Slack refused the message: not_in_channel" });
  delete f.env.BOT_TOKEN;
  await assert.rejects(f.run(runNotify, "t"), /the environment variable BOT_TOKEN is not set/);
  assert.deepEqual(pauses, [1_000, 1_000, 1_000]);
  assert.equal(texts.length, 1);
});

test("without a target, a hook call does nothing and a manual call fails", async () => {
  delete f.domains.web!.slack;
  assert.equal(await f.run(runNotify, "t", "--changed", "x"), "");
  await assert.rejects(f.run(runNotify, "t"), /domain "web" has no "notify" in its config/);
});

test("the daemon sends one ping for a question that only the screen shows", async () => {
  skipPauses();
  const tui = new FakeTui();
  f.tui = tui;
  change({ status: "done" });
  const heard = new Heard();
  const runTick = () => f.run((_, context) => tick(context, heard));
  assert.equal(await runTick(), "");
  tui.dialog = accountScreen();
  assert.equal(await runTick(), "sent a ping, because web/t asks a question");
  tui.dialog = accountScreen(1, 50);
  assert.equal(await runTick(), "");
  assert.deepEqual(texts, ["*web/t* has a question\nThis session belongs to another account\n`orc attach web/t`"]);
  // The hook has its own ping for this one.
  change({ status: "waiting", reason: "permission", message: "Bash: ls" });
  tui.dialog = accountScreen().replaceAll("account", "command");
  assert.equal(await runTick(), "");
  // Slack does not work. The other work of the daemon goes on.
  change({ status: "done" });
  answers = ["not_in_channel", "not_in_channel"];
  tui.dialog = accountScreen().replaceAll("account", "folder");
  assert.match(await runTick(), /^error: ping about web\/t: Slack refused the message/);
  assert.equal(texts.length, 1);
});

test("the hook process sends one ping per state change", async () => {
  mkdirSync(join(f.home, "domains"));
  writeFileSync(join(f.home, "config.yaml"), "max_workers_total: 1\n");
  writeFileSync(
    join(f.home, "domains/web.yaml"),
    `name: web\nrepos: {app: ${f.repo}}\nmax_workers: 1\nnotify: {slack_channel: U1, slack_token_env: BOT_TOKEN}\n`,
  );
  // This process does not have the fake tmux of the fixture. A server that does not run is enough for it.
  writeFileSync(join(f.root, "bin/tmux"), "#!/bin/sh\necho 'no server running on x' >&2\nexit 1\n", { mode: 0o755 });
  const PATH = `${join(f.root, "bin")}:${process.env.PATH}`;
  const env = { ...f.env, ...process.env, PATH, ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: "t" };
  const cli = join(import.meta.dirname, "../src/cli.ts");
  const hook = (event: string, input: object) =>
    spawnSync(process.execPath, [cli, "hook", event], { env, input: JSON.stringify(input) });
  const request = { tool_name: "Bash", tool_input: { command: "ls" } };
  hook("PermissionRequest", request);
  hook("PermissionRequest", request);
  hook("Notification", { notification_type: "permission_prompt", message: "x" });
  for (let i = 0; i < 100 && texts.length === 0; i++) await sleep(50);
  await sleep(300);
  assert.deepEqual(texts, ["*web/t* needs permission\nBash: ls\n`orc attach web/t`"]);
});
