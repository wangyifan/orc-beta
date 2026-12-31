import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { Context } from "../src/commands.ts";
import { runConfig } from "../src/config-command.ts";
import { limitToDomain, loadConfig } from "../src/config.ts";
import { hasOldConfig } from "../src/effects.ts";
import { runLead } from "../src/lead.ts";
import { main } from "../src/main.ts";
import { readConfigDraft } from "../src/review.ts";
import { updateActivity, sessionFiles } from "../src/state.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;
const saved = { ...process.env };

beforeEach(() => {
  f = new Fixture();
  // The history must not depend on the git config of this computer.
  writeFileSync(join(f.root, "gitconfig"), "[user]\n\tname = t\n\temail = t@example.com\n");
  process.env.GIT_CONFIG_GLOBAL = join(f.root, "gitconfig");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  live("config.yaml", "max_workers_total: 4\n");
  live("domains/web.yaml", domain("web"));
  live("domains/orc-config.yaml", domain("orc-config"));
  live("personas/web.md", "---\ngoal: Ship it.\n---\nUse port 1.\n");
});

afterEach(() => {
  chmodSync(join(f.home, "domains"), 0o755);
  f.dispose();
  for (const name of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"]) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

const domain = (name: string, more = "") => `name: ${name}\nrepos: {app: ${f.repo}}\nmax_workers: 2\n${more}`;
const draftPath = (file = "") => join(f.home, "orc-config/draft", file);
const oldPath = () => join(f.home, "orc-config/draft.old");
const read = (file: string) => readFileSync(join(f.home, file), "utf8");

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
const live = (file: string, text: string) => write(join(f.home, file), text);

/** Runs a command with the config of the files, in the session <domain>/<session> or as the user. */
async function run(command: (args: string[], context: Context) => Promise<void>, args: string[], session?: string): Promise<string> {
  const lines: string[] = [];
  const all = loadConfig(f.home);
  const [scope, name] = session?.split("/") ?? [];
  await command(args, {
    config: scope === undefined ? all : limitToDomain(all, scope),
    tmux: f.tmux,
    env: { ...f.env, ORC_SESSION: name },
    print: (line) => lines.push(line),
    warn: (line) => lines.push(`warning: ${line}`),
  });
  return lines.join("\n");
}
const config = (...args: string[]) => run(runConfig, args);
const lead = (...args: string[]) => run(runLead, args);
const view = async () => (await readConfigDraft({ config: loadConfig(f.home) }))!;

/** Creates a draft with these changes. `undefined` removes a file. */
async function draft(changes: Record<string, string | undefined>, message = "A reason"): Promise<void> {
  await run(runConfig, ["draft"], "orc-config/lead");
  for (const [file, text] of Object.entries(changes)) {
    if (text === undefined) rmSync(draftPath(file));
    else write(draftPath(file), text);
  }
  if (message) write(draftPath("message.txt"), `${message}\n`);
}

function history(...args: string[]): string {
  return f.git(f.root, "--git-dir", join(f.home, "config.git"), "--work-tree", f.home, ...args);
}

test("the lead drafts a change, and only the approval of the user makes it live", async () => {
  await draft({ "config.yaml": "max_workers_total: 9\n" }, "More workers");
  assert.equal(await run(runConfig, ["check"], "web/lead"), "the draft has no problem (changes: config.yaml)");
  assert.equal(read("config.yaml"), "max_workers_total: 4\n");
  const { id } = await view();
  const diff = await config("diff");
  assert.match(diff, new RegExp(`^draft ${id}: More workers\n\nconfig\\.yaml \\(changed, \\+1 -1\\)\n  - max_workers_total: 4\n  \\+ max_workers_total: 9\n`));
  assert.match(diff, new RegExp(`orc config approve ${id}$`));

  assert.equal(await config("approve", id), "approved: More workers\n  changed  config.yaml\nnext:\n  nothing to do, the change works at once");
  assert.equal(read("config.yaml"), "max_workers_total: 9\n");
  assert.ok(!existsSync(draftPath()));
  assert.deepEqual(readdirSync(f.home).filter((name) => name.endsWith(".tmp")), []);
});

test("no agent can approve or reject, also not the lead that wrote the draft", async () => {
  await draft({ "config.yaml": "max_workers_total: 9\n" });
  for (const session of ["orc-config/lead", "web/lead", "web/t"]) {
    await assert.rejects(run(runConfig, ["approve"], session), /only the user can approve a draft/);
    await assert.rejects(run(runConfig, ["reject"], session), /only the user can reject a draft/);
  }
  assert.equal(read("config.yaml"), "max_workers_total: 4\n");
});

test("only the lead of orc-config and the user start a draft, and only with this domain", async () => {
  await assert.rejects(run(runConfig, ["draft"], "web/lead"), /only the lead of orc-config writes drafts/);
  await assert.rejects(run(runConfig, ["draft"], "orc-config/t"), /only the lead of orc-config writes drafts/);
  assert.match(await config("draft"), /^created a draft in /);
  rmSync(join(f.home, "orc-config"), { recursive: true });
  rmSync(join(f.home, "domains/orc-config.yaml"));
  await assert.rejects(config("draft"), /there is no domain "orc-config".*"orc init".*docs\/config\.md/);
  assert.match(await config("check"), /^the live config in .* has no problem \(there is no draft\)$/);
});

test("rejects bad arguments, and says if there is no draft", async () => {
  for (const args of [[], ["show"], ["check", "x"], ["approve", "a", "b"]]) await assert.rejects(config(...args), /expected draft, check/);
  await assert.rejects(config("approve", "--new"), /--new belongs to "orc config draft"/);
  for (const action of ["diff", "approve", "reject"]) await assert.rejects(config(action), /there is no draft of the config/);
  assert.equal(await readConfigDraft({ config: loadConfig(f.home) }), undefined);
});

test("a new draft never throws away the changes of the old one", async () => {
  await draft({}, "");
  live("config.yaml", "max_workers_total: 5\n");
  await config("draft"); // Without a change, it only takes the new live files.
  assert.equal(readFileSync(draftPath("config.yaml"), "utf8"), "max_workers_total: 5\n");
  assert.ok(!existsSync(oldPath()));
  for (const file of ["message.txt", "notes.txt", "personas/web.md"]) {
    write(draftPath(file), "mine");
    await assert.rejects(config("draft"), /there is a draft with changes.*--new/);
    assert.equal(readFileSync(draftPath(file), "utf8"), "mine");
    assert.match(await config("draft", "--new"), /^moved the old draft to .*draft\.old\ncreated a draft/);
    assert.equal(readFileSync(join(oldPath(), file), "utf8"), "mine");
  }
  writeFileSync(draftPath(".base.json"), "{");
  await assert.rejects(config("draft"), /has no usable copy of the live files.*--new/);
  assert.match(await config("draft", "--new"), /created a draft/);
});

test("a hand-made change of a live file stops the approval and stays", async () => {
  await draft({ "config.yaml": "max_workers_total: 9\n" });
  live("personas/web.md", "---\ngoal: By hand.\n---\n");
  live("domains/data.yaml", domain("data"));
  const names = /somebody has changed these live files.*: domains\/data\.yaml, personas\/web\.md\. Nothing was overwritten.*--new/;
  await assert.rejects(config("approve"), names);
  await assert.rejects(config("check"), names);
  assert.deepEqual((await view()).conflicts, ["domains/data.yaml", "personas/web.md"]);
  assert.match(await config("diff"), /changed by somebody else since the start of the draft: domains\/data\.yaml, personas\/web\.md$/);
  assert.equal(read("config.yaml"), "max_workers_total: 4\n");
  assert.match(read("personas/web.md"), /By hand/);

  // The way on: a new draft from the present files, with the old one next to it.
  await config("draft", "--new");
  renameSync(join(oldPath(), "config.yaml"), draftPath("config.yaml"));
  write(draftPath("message.txt"), "Again");
  await config("approve");
  assert.match(read("personas/web.md"), /By hand/);
  assert.equal(read("config.yaml"), "max_workers_total: 9\n");
});

test("a deleted live file is a change too, and the same change by hand is none", async () => {
  await draft({ "config.yaml": "max_workers_total: 9\n" });
  live("config.yaml", "max_workers_total: 9\n");
  assert.deepEqual((await view()).conflicts, []);
  rmSync(join(f.home, "personas/web.md"));
  await assert.rejects(config("approve"), /live files.*: personas\/web\.md\. /);
  live("personas/web.md", "---\ngoal: Ship it.\n---\nUse port 1.\n");
  await config("approve");
});

test("the approval is only for the version that the user has seen", async () => {
  await draft({ "config.yaml": "max_workers_total: 9\n" });
  const { id } = await view();
  for (const [file, text] of [["config.yaml", "max_workers_total: 99\n"], ["message.txt", "Another reason"]] as const) {
    const old = readFileSync(draftPath(file), "utf8");
    write(draftPath(file), text);
    await assert.rejects(config("approve", id), /the draft has changed since you looked at it/);
    write(draftPath(file), old);
  }
  // A false copy of the live files would hide a change.
  const base = readFileSync(draftPath(".base.json"), "utf8");
  write(draftPath(".base.json"), base.replace("max_workers_total: 4", "max_workers_total: 9"));
  await assert.rejects(config("approve", id), /the draft has changed/);
  write(draftPath("personas/web.md"), "---\ngoal: x\n---\n");
  assert.deepEqual((await view()).files.map(({ path }) => path), ["personas/web.md"]);
  write(draftPath("config.yaml"), "max_workers_total: 9\n");
  live("config.yaml", "max_workers_total: 5\n");
  await assert.rejects(config("approve"), /live files.*config\.yaml/);
});

test("a wrong draft shows all problems at once, without a path of the draft", async () => {
  await draft(
    {
      "config.yaml": "max_workers_total: 0\nweb: {prt: 1}\n",
      "domains/web.yaml": `name: web\nrepos: {gone: /nonexistent/repo, plain: ${f.home}}\nmax_workers: 1\n`,
      "domains/data.yaml": "name: other\n",
      "personas/web.md": "no front matter",
      "personas/ghost.md": "---\ngoal: x\n---\n",
      "domains/web.yml": "",
      "notes.txt": "",
    },
    "",
  );
  symlinkSync(join(f.home, "config.yaml"), draftPath("personas/orc-config.md"));
  const { problems, effects } = await view();
  assert.equal(effects, undefined);
  const expected = [
    /^config\.yaml: "max_workers_total" must be/,
    /^config\.yaml: "web": unknown key "prt"/,
    /^domains\/data\.yaml: "name" must match/,
    /^domains\/data\.yaml: missing required key "repos"/,
    /^domains\/web\.yaml: "repos\.gone": \/nonexistent\/repo does not exist$/,
    /^domains\/web\.yaml: "repos\.plain": .* is not a git repo/,
    /^personas\/web\.md: must start with "---"/,
    /^personas\/ghost\.md: there is no domain with this name$/,
    /^domains\/web\.yml: is not a part of the config/,
    /^notes\.txt: is not a part/,
    /^personas\/orc-config\.md: is not a part/,
    /^message\.txt: is missing/,
  ];
  for (const pattern of expected) assert.ok(problems.some((problem) => pattern.test(problem)), `${pattern} in\n${problems.join("\n")}`);
  assert.ok(!problems.some((problem) => problem.includes("draft/")));
  for (const action of ["check", "approve"]) {
    await assert.rejects(config(action), ({ message }: Error) => message.startsWith("the draft has ") && problems.every((problem) => message.includes(`\n  ${problem}`)));
  }
  assert.equal(read("config.yaml"), "max_workers_total: 4\n");
  assert.ok(existsSync(draftPath()));
});

test("a draft without a domain or without config.yaml is wrong, and so is a message with two lines", async () => {
  await draft({ "config.yaml": undefined, "domains/web.yaml": undefined, "domains/orc-config.yaml": undefined }, "a\nb");
  const { problems } = await view();
  for (const text of ["config.yaml: not found", "domains: no domain files", "message.txt: must have only one line"]) {
    assert.ok(problems.some((problem) => problem.startsWith(text)), text);
  }
});

test("orc config check also works in each session if the live config is broken, and reports the personas with it", async () => {
  live("domains/web.yaml", domain("web", "chekcs: []\n"));
  live("personas/web.md", "x");
  live("personas/ghost.md", "---\ngoal: x\n---\n");
  const err: string[] = [];
  const env = { ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: "t" };
  assert.equal(await main(["config", "check"], { env, out: () => {}, err: (line) => err.push(line) }), 1);
  assert.match(err.join("\n"), /^orc: the live config in .* has 3 problems\n {2}domains\/web\.yaml: unknown key "chekcs".*\n {2}personas\/ghost\.md: there is no domain.*\n {2}personas\/web\.md: must start/);
});

test("a new domain comes with its persona and needs a start", async () => {
  await draft({ "domains/data.yaml": domain("data"), "personas/data.md": "---\ngoal: Data.\n---\n" });
  assert.deepEqual((await view()).effects, { startLeads: ["data"], restartLeads: [] });
  assert.match(await config("approve"), /\n {2}added {4}domains\/data\.yaml\n {2}added {4}personas\/data\.md\nnext:\n {2}orc lead start data /);
  assert.equal(loadConfig(f.home).domains.data?.name, "data");
});

test("a domain in use cannot be removed", async () => {
  await lead("start", "web");
  const worktree = join(f.home, "web/worktrees/t");
  mkdirSync(worktree, { recursive: true });
  await draft({ "domains/web.yaml": undefined, "personas/web.md": undefined });
  await assert.rejects(config("approve"), /domains\/web\.yaml: cannot be removed.*a lead \("orc lead stop web"\), the directory .*worktrees\/t$/);
  await lead("stop", "web");
  await assert.rejects(config("approve"), /still has the directory/);
  rmSync(worktree, { recursive: true });
  write(sessionFiles(f.home, "web", "t").state, '{"role":"worker","status":"queued"}');
  await assert.rejects(config("approve"), /still has the worker t \("orc rm web\/t"\)/);
  rmSync(sessionFiles(f.home, "web", "t").state);
  assert.match(await config("approve"), /\n {2}removed {2}domains\/web\.yaml\n {2}removed {2}personas\/web\.md\nnext:\n {2}nothing/);
  assert.deepEqual(Object.keys(loadConfig(f.home).domains), ["orc-config"]);
  assert.ok(!existsSync(join(f.home, "personas/web.md")));
});

test("the approval keeps the mode of a file, and a link of the user", async () => {
  const elsewhere = join(f.root, "web.md");
  renameSync(join(f.home, "personas/web.md"), elsewhere);
  symlinkSync(elsewhere, join(f.home, "personas/web.md"));
  chmodSync(join(f.home, "config.yaml"), 0o600);
  await draft({ "config.yaml": "max_workers_total: 9\n", "personas/web.md": "---\ngoal: New.\n---\n" });
  await config("approve");
  assert.equal(statSync(join(f.home, "config.yaml")).mode & 0o777, 0o600);
  assert.ok(lstatSync(join(f.home, "personas/web.md")).isSymbolicLink());
  assert.match(readFileSync(elsewhere, "utf8"), /New/);
});

test("a failure in the middle brings the old files back", async () => {
  await draft({ "personas/web.md": "---\ngoal: New.\n---\n", "domains/web.yaml": domain("web", "checks: [a]\n") });
  chmodSync(join(f.home, "domains"), 0o555);
  await assert.rejects(config("approve"), /cannot write the config: .* \(the live files are as before\)$/);
  chmodSync(join(f.home, "domains"), 0o755);
  assert.match(read("personas/web.md"), /Ship it/);
  assert.equal(read("domains/web.yaml"), domain("web"));
  await config("approve"); // The draft is still there.
  assert.match(read("personas/web.md"), /New/);
});

test("reject keeps the draft for a way back", async () => {
  await draft({ "config.yaml": "max_workers_total: 9\n" });
  const { id } = await view();
  const undo = /undo {2}mv (\S+) (\S+)/.exec(await config("reject"))!;
  assert.equal(await readConfigDraft({ config: loadConfig(f.home) }), undefined);
  assert.equal(read("config.yaml"), "max_workers_total: 4\n");
  renameSync(undo[1]!, undo[2]!);
  await config("approve", id);
  assert.equal(read("config.yaml"), "max_workers_total: 9\n");
});

test("the approval creates the history, and gives older changes their own commit", async () => {
  await draft({ "config.yaml": "max_workers_total: 9\n" }, "More workers");
  await config("approve");
  assert.equal(history("log", "--format=%s"), "More workers\nSave the live files before an approved change");
  assert.equal(history("show", "--name-only", "--format="), "config.yaml");
  assert.deepEqual(history("ls-files").split("\n"), ["config.yaml", "domains/orc-config.yaml", "domains/web.yaml", "personas/web.md"]);
  assert.ok(!existsSync(join(f.home, ".git")));

  // By hand, and then a removal with the draft.
  live("domains/web.yaml", domain("web", "checks: [make]\n"));
  await draft({ "personas/web.md": undefined }, "No persona");
  await config("approve");
  assert.equal(history("log", "--format=%s", "-2"), "No persona\nSave the live files before an approved change");
  assert.equal(history("show", "--name-status", "--format="), "D\tpersonas/web.md");
  assert.equal(history("show", "--name-only", "--format=", "HEAD~"), "domains/web.yaml");

  await draft({ "config.yaml": "max_workers_total: 1\n" }, "Fewer");
  await config("approve");
  assert.equal(history("log", "--format=%s", "-2"), "Fewer\nNo persona");
  assert.equal(history("status", "--porcelain", "--untracked-files=no"), "");
});

test("a failure of git is only a warning", async () => {
  await draft({ "config.yaml": "max_workers_total: 9\n" });
  writeFileSync(join(f.root, "gitconfig"), "[user]\n\tuseConfigOnly = true\n");
  assert.match(await config("approve"), /^warning: the state before .*git commit failed: .*\nwarning: the change is live, but not in the history\. .*\napproved: A reason/);
  assert.equal(read("config.yaml"), "max_workers_total: 9\n");
  assert.ok(!existsSync(draftPath()));

  writeFileSync(join(f.root, "gitconfig"), "[user]\n\tname = t\n\temail = t@example.com\n");
  await draft({ "config.yaml": "max_workers_total: 8\n" });
  writeFileSync(join(f.home, "config.git/index.lock"), "");
  assert.match(await config("approve"), /warning: .*git add failed: .*index\.lock/);
  assert.equal(read("config.yaml"), "max_workers_total: 8\n");
});

test("the draft as data has the hunks, the full text and hides nothing", async () => {
  const long = `${"x".repeat(3000)}END`;
  await draft({ "personas/web.md": `---\ngoal: Ship it.\n---\n${long}\n\u001b[2Khidden\u202e\n`, "domains/orc-config.yaml": undefined, "domains/data.yaml": domain("data") });
  const { files, message, problems, id } = await view();
  assert.equal(message, "A reason");
  assert.deepEqual(problems, []);
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.deepEqual(files.map(({ path, status, added, removed }) => [path, status, added, removed]), [
    ["domains/data.yaml", "added", 3, 0],
    ["domains/orc-config.yaml", "deleted", 0, 3],
    ["personas/web.md", "changed", 2, 1],
  ]);
  assert.equal(files[0]?.text, domain("data"));
  assert.equal(files[1]?.text, undefined);
  assert.ok(files[2]?.hunks[0]?.lines.some(({ kind, text }) => kind === "added" && text === long));
  const diff = await config("diff");
  assert.ok(diff.includes("END") && diff.includes("\\u{1b}[2Khidden\\u{202e}") && !diff.includes("\u001b"));
});

test("each key of the config needs what it really needs", async () => {
  live("domains/data.yaml", domain("data"));
  live("config.yaml", "max_workers_total: 4\nweb: {port: 4000, bind: [127.0.0.1]}\n");
  f.initRepo("lib", "main");
  for (const name of ["web", "data", "orc-config"]) await lead("start", name);
  const web = (more: string) => ({ "domains/web.yaml": domain("web", more) });
  const global = (more: string, port = "port: 4000") => ({ "config.yaml": `max_workers_total: 4\nweb: {${port}, bind: [127.0.0.1]${more}}\n` });
  const none: [string[], boolean] = [[], false];
  const cases: [Record<string, string | undefined>, [string[], boolean]][] = [
    [{ "personas/web.md": "---\ngoal: Other.\n---\nUse port 1.\n" }, [["web"], false]],
    [{ "personas/web.md": "---\ngoal: Ship it.\n---\nUse port 2.\n" }, [["web"], false]],
    [{ "personas/web.md": undefined }, [["web"], false]],
    // The lead of orc-config can read the repos of all domains.
    [{ "domains/web.yaml": `name: web\nrepos: {app: ${f.repo}, lib: ${join(f.root, "lib")}}\nmax_workers: 2\n` }, [["orc-config", "web"], false]],
    [{ "domains/web.yaml": `name: web\nrepos: {app: ${f.repo}}\nmax_workers: 3\n` }, [["web"], false]],
    [web("checks: [make]\n"), [["web"], false]],
    [web("copy: {app: [.env]}\n"), [["web"], false]],
    [web("permissions: {allow: [Bash(make *)]}\n"), [["web"], false]],
    [web("notify: {slack_channel: C1, slack_token_env: T}\n"), none],
    [web("worker: {model: opus, effort: low}\n"), none],
    [web("avatar: none\navatar_color: \"#b4893b\"\n"), none],
    [web("display_name: Shop AI\n"), none],
    [web("# only a comment\n"), none],
    [{ "config.yaml": "max_workers_total: 5\nweb: {port: 4000, bind: [127.0.0.1]}\n" }, none],
    [{ "config.yaml": "max_workers_total: 4\nweb: {port: 4000, bind: [127.0.0.1]}\nworker: {model: opus}\n" }, none],
    [global("", "port: 4001"), [[], true]],
    [{ "config.yaml": 'max_workers_total: 4\nweb: {port: 4000, bind: ["::1"]}\n' }, [[], true]],
    [global(", token_file: /tmp/x"), [[], true]],
    [global(", sounds: {done: /tmp/x.mp3}"), none],
  ];
  for (const [changes, [restartLeads, restartsWeb]] of cases) {
    await draft(changes);
    const { effects, problems } = await view();
    const label = JSON.stringify(changes);
    assert.deepEqual(problems, [], label);
    assert.deepEqual([effects?.restartLeads, effects?.restartWeb !== undefined, effects?.startLeads], [restartLeads, restartsWeb, []], label);
    await config("reject");
  }
});

test("a change that needs a login names make web-token, because the page would not start again", async () => {
  const command = async (web: string) => {
    await draft({ "config.yaml": `max_workers_total: 4\nweb: ${web}\n` });
    const { effects } = await view();
    await config("reject");
    return effects?.restartWeb ?? "";
  };
  const open = "{bind: [127.0.0.1, 100.64.0.7]}";
  assert.match(await command("{port: 4000}"), /^(systemctl|launchctl) /);
  assert.equal(await command(open), `make -C '${join(import.meta.dirname, "..")}' web-token`);
  assert.match(await command(`{token_file: ${f.root}/none}`), /^make .* web-token$/);
  writeFileSync(join(f.home, "web-token"), "a-long-test-token\n", { mode: 0o600 });
  assert.match(await command(open), /^(systemctl|launchctl) /);
});

test("a display name works at once, and the diff has it", async () => {
  await lead("start", "web");
  await draft({ "domains/web.yaml": domain("web", "display_name: Shop AI\n") });
  assert.match(await config("diff"), /\+ display_name: Shop AI\n[^]*nothing to do, the change works at once/);
  assert.match(await config("approve"), /next:\n {2}nothing to do, the change works at once$/);
  assert.equal(loadConfig(f.home).domains.web?.displayName, "Shop AI");
  assert.equal(hasOldConfig(loadConfig(f.home), "web"), false);

  await draft({ "domains/web.yaml": domain("web", "display_name: 5\n") });
  assert.match((await view()).problems.join(), /"display_name" must be a text/);
});

test("a lead has an old config until it has restarted, and its memory index does not count", async () => {
  const isOld = (name = "web") => hasOldConfig(loadConfig(f.home), name);
  assert.equal(isOld(), false); // It does not run.
  await lead("start", "web");
  live("memory/web/MEMORY.md", "- [a](a.md): new\n");
  live("domains/data.yaml", domain("data"));
  assert.equal(isOld(), false);

  await draft({ "domains/web.yaml": domain("web", "checks: [make]\n"), "config.yaml": "max_workers_total: 4\nweb: {port: 1}\n" });
  assert.match(await config("approve"), /next:\n {2}orc lead restart web .*\n {2}systemctl --user restart orc-web |next:\n {2}orc lead restart web .*\n {2}launchctl /);
  assert.equal(isOld(), true);
  assert.deepEqual([isOld("orc-config"), isOld("data")], [false, false]);

  // Another change does not name this lead again, but the lead still has the old config.
  await draft({ "config.yaml": "max_workers_total: 5\nweb: {port: 1}\n" });
  assert.deepEqual((await view()).effects, { startLeads: [], restartLeads: [] });
  assert.equal(isOld(), true);
  updateActivity(sessionFiles(f.home, "web", "lead").state, { status: "done" });
  await lead("restart", "web");
  assert.equal(isOld(), false);

  live("personas/web.md", "broken");
  assert.equal(isOld(), true);
  await lead("stop", "web");
  assert.equal(isOld(), false);
});
