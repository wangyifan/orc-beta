import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { loadConfig, orcHome } from "../src/config.ts";
import { OrcError } from "../src/errors.ts";
import { isMac, realPath } from "../src/macos.ts";

const WEB = "name: web\nrepos:\n  shop_web: ~/projects/shop_web\nmax_workers: 2\n";
let home: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "orc-test-")));
  mkdirSync(join(home, "domains"));
  write("config.yaml", "max_workers_total: 4\n");
  write("domains/web.yaml", WEB);
});

afterEach(() => rmSync(home, { recursive: true }));

function write(file: string, text: string): void {
  writeFileSync(join(home, file), text);
}

function loadError(dir = home): string {
  try {
    loadConfig(dir);
  } catch (error) {
    assert.ok(error instanceof OrcError);
    return error.message;
  }
  assert.fail("loadConfig did not throw");
}

test("loads the global config and the domains", () => {
  write("domains/data.yaml", "name: data\nrepos: {shop_ai: /srv/shop_ai}\nmax_workers: 1\nchecks: [make test]\ncopy: {shop_ai: [.env.local]}\npermissions: {allow: [Bash(make *)]}\nnotify: {slack_channel: C1, slack_token_env: BOT_TOKEN}\n");
  const config = loadConfig(home);
  assert.equal(config.allDomains, config.domains);
  assert.deepEqual([config.home, config.maxWorkers], [home, 4]);
  assert.deepEqual(config.domains, {
    data: { name: "data", repos: { shop_ai: "/srv/shop_ai" }, copy: { shop_ai: [".env.local"] }, maxWorkers: 1, checks: ["make test"], allow: ["Bash(make *)"], slack: { channel: "C1", tokenEnv: "BOT_TOKEN" }, worker: {} },
    web: { name: "web", repos: { shop_web: join(homedir(), "projects/shop_web") }, copy: {}, maxWorkers: 2, checks: [], allow: [], slack: undefined, worker: {} },
  });
});

test("the example config is valid", () => {
  const config = loadConfig(join(import.meta.dirname, "../examples"));
  assert.deepEqual(Object.keys(config.domains), ["web"]);
  assert.deepEqual(config.domains.web?.worker, { model: "opus", effort: "high" });
});

test("each key of the worker part of a domain wins over config.yaml", () => {
  const worker = () => loadConfig(home).domains.web?.worker;
  write("domains/web.yaml", `${WEB}worker: {effort: max}\n`);
  assert.deepEqual(worker(), { effort: "max" });
  write("config.yaml", "max_workers_total: 4\nworker: {model: opus, effort: high}\n");
  assert.deepEqual(worker(), { model: "opus", effort: "max" });
  write("domains/web.yaml", `${WEB}worker: {model: "us.anthropic.claude-opus-5-6-v1:0[1m]"}\n`);
  assert.deepEqual(worker(), { model: "us.anthropic.claude-opus-5-6-v1:0[1m]", effort: "high" });
  write("domains/web.yaml", WEB);
  assert.deepEqual(worker(), { model: "opus", effort: "high" });
});

test("rejects a worker part with a wrong effort, a model that could be an option, or an unknown key", () => {
  const both = (text: string) => {
    write("config.yaml", `max_workers_total: 4\nworker: ${text}\n`);
    write("domains/web.yaml", `${WEB}worker: ${text}\n`);
    return loadError().split("\n").slice(1);
  };
  for (const effort of ["highest", "High", "3", "", "[high]"]) {
    const errors = both(`{effort: ${effort}}`);
    assert.equal(errors.length, 2);
    for (const error of errors) assert.match(error, /yaml: "worker\.effort" must be one of low, medium, high, xhigh, max$/);
  }
  for (const model of ["--settings", "-p", "''", "opus high", "opus;", "5", ""]) {
    const errors = both(`{model: ${model}}`);
    assert.equal(errors.length, 2, model);
    for (const error of errors) assert.match(error, /yaml: "worker\.model" must be the name of a model/);
  }
  for (const error of both("{modle: opus}")) assert.match(error, /"worker": unknown key "modle" \(known keys: model, effort\)/);
  for (const error of both("opus")) assert.match(error, /"worker" must be a mapping/);
});

test("the web UI listens only on localhost or Tailscale", () => {
  const web = (text: string) => write("config.yaml", `max_workers_total: 4\nweb: ${text}\n`);
  write("config.yaml", "max_workers_total: 4\n");
  write("domains/web.yaml", "name: web\nrepos: {shop_web: /srv/shop_web}\nmax_workers: 2\n");
  assert.deepEqual(loadConfig(home).web, { port: 4680, bind: ["127.0.0.1"], tokenFile: join(home, "web-token"), sounds: {} });
  web('{port: 80, bind: ["100.64.0.7", "::1", "fd7a:115c:a1e0::1"], token_file: ~/t}');
  assert.deepEqual(loadConfig(home).web, { port: 80, bind: ["100.64.0.7", "::1", "fd7a:115c:a1e0::1"], tokenFile: join(homedir(), "t"), sounds: {} });
  web('{bind: ["0.0.0.0", "192.168.1.5", "::", "localhost"], port: 70000, token: x}');
  const error = loadError();
  for (const address of ["0.0.0.0", "192.168.1.5", "::", "localhost"]) assert.ok(error.includes(`"${address}" must be a localhost or Tailscale address`));
  assert.match(error, /unknown key "token" \(known keys: port, bind, token_file, sounds\)/);
  assert.match(error, /"web.port" must be at most 65535/);
});

test("a wrong sound file does not stop a command, because only the page needs it", () => {
  const sounds = (text: string) => {
    write("config.yaml", `max_workers_total: 4\nweb: {sounds: ${text}}\n`);
    return loadConfig(home).web.sounds;
  };
  assert.deepEqual(sounds("{question: ~/ring.wav, done: /none.wav}"), { question: join(homedir(), "ring.wav"), done: "/none.wav" });
  assert.deepEqual(sounds("{done: ring.wav}"), { done: "ring.wav" });
  assert.deepEqual(sounds("{question: 5, done: }"), { question: "", done: "" });
  assert.deepEqual(sounds("{}"), {});
});

test("a wrong picture of a lead does not stop a command, because only the page needs it", () => {
  const avatar = (line: string) => {
    write("domains/web.yaml", `${WEB}${line}\n`);
    return loadConfig(home).domains.web;
  };
  assert.equal(avatar("avatar: ~/web.webp")?.avatar, join(homedir(), "web.webp"));
  assert.equal(avatar("avatar: /none.png")?.avatar, "/none.png");
  for (const name of ["web.webp", "locksmith", "locksmit", "none"]) assert.equal(avatar(`avatar: ${name}`)?.avatar, name);
  for (const wrong of ["avatar: 5", "avatar:", "avatar: {file: /a.png}"]) assert.equal(avatar(wrong)?.avatar, "", wrong);
  assert.equal("avatar" in avatar("")!, false);
  write("domains/web.yaml", `${WEB}avatars: /a.png\n`);
  assert.match(loadError(), /unknown key "avatars" \(known keys: .*, avatar, avatar_color\)/);
});

test("the color of a lead has one strict format, because the page uses it in a style", () => {
  const color = (line: string) => write("domains/web.yaml", `${WEB}${line}\n`);
  for (const right of ["#b4893b", "#B4893B", "#000000"]) {
    color(`avatar_color: "${right}"`);
    assert.equal(loadConfig(home).domains.web?.avatarColor, right);
  }
  color("");
  assert.equal("avatarColor" in loadConfig(home).domains.web!, false);
  const wrong = ["b4893b", "#fff", "#b4893b80", "#b4893g", " #b4893b", "#b4893b;", "#b4893b\\n", "red", "url(https://example.com)", ""];
  for (const value of [...wrong.map((text) => `"${text}"`), "123456", "[\"#b4893b\"]", "true"]) {
    color(`avatar_color: ${value}`);
    assert.match(loadError(), /domains\/web\.yaml: "avatar_color" must be # and six hex digits in quotes, such as "#b4893b"/, value);
  }
  for (const empty of ["avatar_color: #b4893b", "avatar_color:"]) {
    color(empty);
    assert.match(loadError(), /"avatar_color" is empty\. Put the color in quotes, such as "#b4893b", because YAML reads a # without quotes as a comment/);
  }
});

test("a display name is one short line that the user can see, and the domain keeps its name", () => {
  const show = (value: string) => {
    write("domains/web.yaml", `${WEB}display_name: ${value}\n`);
    return loadConfig(home).domains.web;
  };
  const wide = "名".repeat(40);
  const texts = ["Shop AI", "网站", "🐳 Web", "👨‍💻 Dev", "❤️", "A & B <b>x</b>", "@channel", wide, "🐳".repeat(40)];
  for (const text of texts) assert.deepEqual([show(JSON.stringify(text))?.displayName, show(JSON.stringify(text))?.name], [text, "web"]);
  assert.equal(show('"  Shop\u3000AI \u00a0"')?.displayName, "Shop\u3000AI", "without the spaces at the start and the end");
  assert.equal(show(`" ${wide} "`)?.displayName, wide);
  // The same as without the key.
  for (const same of ["web", '" web "']) assert.equal("displayName" in show(same)!, false);
  write("domains/web.yaml", WEB);
  assert.equal("displayName" in loadConfig(home).domains.web!, false);

  const refused = (value: string) => {
    write("domains/web.yaml", `${WEB}display_name: ${value}\n`);
    return loadError();
  };
  for (const value of ["2026", "true", "[Shop]", "{a: b}", "1.5"]) assert.match(refused(value), /domains\/web\.yaml: "display_name" must be a text\. Put it in quotes/, value);
  for (const value of ["", "null", "# Shop", '""', '"   "', '"\u3164"', '"\u200d"']) assert.match(refused(value), /"display_name" is empty\. Delete the line/, value);
  const hidden = { "a\\nb": "a", "a\\n": "a", "\\ra": "d", "a\\u001b[2K": "1b", "a\\x7f": "7f", "a\\u0085b": "85", "a\\u2028b": "2028", "a\\u202eb": "202e", "a\\u2066b": "2066", "\\u200fa": "200f", "a\\u200bb": "200b", "\\ufeffa": "feff" };
  for (const [value, code] of Object.entries(hidden)) assert.ok(refused(`"${value}"`).endsWith(`"display_name" must be one line without hidden characters, but it has \\u{${code}}`), value);
  assert.match(refused('"a\\tb"'), /but it has a tab$/);
  assert.match(refused("|\n  Shop AI"), /must be one line/);
  assert.match(refused(`${wide}x`), /"display_name" must have at most 40 characters, but it has 41/);
});

test("rejects a sound for an event that it does not know", () => {
  write("config.yaml", "max_workers_total: 4\nweb: {sounds: {error: /a.wav}}\n");
  assert.match(loadError(), /"web\.sounds": unknown key "error" \(known keys: question, done\)/);
  write("config.yaml", "max_workers_total: 4\nweb: {sounds: /a.wav}\n");
  assert.match(loadError(), /"web\.sounds" must be a mapping/);
});

test("reports every problem at once, with the file name", () => {
  write("config.yaml", "max_worker: 4\n");
  write("domains/web.yaml", "name: site\nrepos: {shop_web: projects/shop_web}\nmax_workers: 0\n");
  const config = join(home, "config.yaml");
  const web = join(home, "domains/web.yaml");
  assert.deepEqual(loadError().split("\n"), [
    "invalid config",
    `  ${config}: unknown key "max_worker" (known keys: max_workers_total, web, worker)`,
    `  ${config}: missing required key "max_workers_total"`,
    `  ${web}: "name" must match the file name ("web")`,
    `  ${web}: "repos.shop_web" must be an absolute path or start with ~/`,
    `  ${web}: "max_workers" must be a positive integer`,
  ]);
});

test("reports missing required domain keys", () => {
  write("domains/web.yaml", "checks: []\n");
  for (const key of ["name", "repos", "max_workers"]) {
    assert.match(loadError(), new RegExp(`missing required key "${key}"`));
  }
});

test("rejects a notify target that it does not know", () => {
  for (const notify of [
    ...["ntfy", "{}", "{slack_channel: C1}", "{slack_channel: '#general', slack_token_env: T}"],
    ...["{slack_channel: C1, slack_token_env: xoxb-1}", "{slack_channel: C1, slack_token_env: T, ntfy: x}"],
  ]) {
    write("domains/web.yaml", `${WEB}notify: ${notify}\n`);
    assert.match(loadError(), /"notify" must have "slack_channel" .* and "slack_token_env"/);
  }
});

test("rejects a domain name that is a directory of orc", () => {
  write("domains/memory.yaml", WEB.replace("name: web", "name: memory"));
  assert.match(loadError(), /domain name "memory" is reserved/);
});

test("rejects a copy list with an unknown repo or a path outside the repo", () => {
  write("domains/web.yaml", `${WEB}copy: {shop_web: [/etc/passwd, a/../../b, ok/.env], other: [x]}\n`);
  const error = loadError();
  assert.match(error, /"copy\.shop_web": "\/etc\/passwd" must be a path in the repo/);
  assert.match(error, /"copy\.shop_web": "a\/\.\.\/\.\.\/b" must be a path in the repo/);
  assert.match(error, /"copy\.other" is not in "repos"/);
  assert.doesNotMatch(error, /ok\/\.env/);
  write("domains/web.yaml", `${WEB}copy: [.env.local]\n`);
  assert.match(loadError(), /"copy" must map a repo name to a list of files/);
});

test("rejects permissions that it does not know", () => {
  write("domains/web.yaml", `${WEB}permissions: {deny: [Bash]}\n`);
  assert.match(loadError(), /"permissions" must have one key, "allow"/);
  write("domains/web.yaml", `${WEB}permissions: {allow: Bash}\n`);
  assert.match(loadError(), /"permissions\.allow" must be a list of Claude Code permission rules/);
});

test("reports a missing home directory", () => {
  const message = loadError(join(home, "missing"));
  assert.match(message, /config\.yaml: not found/);
  assert.match(message, /domains: not found/);
});

test("reports a directory without domain files", () => {
  rmSync(join(home, "domains/web.yaml"));
  assert.match(loadError(), /no domain files/);
});

test("reports a YAML syntax error on one line with its position", () => {
  write("config.yaml", "max_workers_total: [4\n");
  const lines = loadError().split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[1] ?? "", /config\.yaml: YAML syntax error: .*line \d+, column \d+$/);
});

test("reports an empty file", () => {
  write("config.yaml", "");
  assert.match(loadError(), /config\.yaml: must be a YAML mapping/);
});

test("ORC_HOME overrides ~/.orc", () => {
  assert.equal(orcHome({ ORC_HOME: "/srv/orc" }), "/srv/orc");
  assert.equal(orcHome({ ORC_HOME: "examples" }), join(process.cwd(), "examples"));
  const standard = join(homedir(), ".orc");
  // The home of the user can be a link, and orc uses the real path on macOS.
  assert.equal(orcHome({}), isMac ? realPath(standard) : standard);
});
