import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { COMMANDS, type Command } from "../src/commands.ts";
import { OrcError } from "../src/errors.ts";
import { main } from "../src/main.ts";

const EXAMPLES = join(import.meta.dirname, "../examples");

async function orc(argv: string[], home = EXAMPLES, commands?: Command[], env: NodeJS.ProcessEnv = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    argv,
    { env: { ORC_HOME: home, ...env }, out: (line) => out.push(line), err: (line) => err.push(line) },
    commands,
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("--help lists every command that works and needs no config", async () => {
  const { code, out } = await orc(["--help"], "/nonexistent");
  assert.equal(code, 0);
  for (const { name, run, early } of COMMANDS) assert.equal(new RegExp(`^  ${name}( |$)`, "m").test(out), Boolean(run ?? early), name);
});

test("no arguments prints the help and fails", async () => {
  const { code, out } = await orc([]);
  assert.equal(code, 1);
  assert.match(out, /^usage: orc/);
});

test("<command> --help prints the usage of the command", async () => {
  const { code, out } = await orc(["new", "--help"], "/nonexistent");
  assert.equal(code, 0);
  assert.match(out, /^usage: orc new <domain> <task>/);
});

test("inside a session, commands see only the domain of the session", async () => {
  const seen: string[][] = [];
  const spy: Command = {
    ...{ name: "spy", args: "", summary: "" },
    run: async (_, { config }) => void seen.push(Object.keys(config.domains)),
  };
  const home = mkdtempSync(join(tmpdir(), "orc-main-"));
  cpSync(EXAMPLES, home, { recursive: true });
  writeFileSync(join(home, "domains/data.yaml"), "name: data\nrepos: {etl: /etl}\nmax_workers: 1\n");
  assert.equal((await orc(["spy"], home, [spy])).code, 0);
  assert.equal((await orc(["spy"], home, [spy], { ORC_DOMAIN: "web" })).code, 0);
  assert.deepEqual(seen, [["data", "web"], ["web"]]);
  const { code, err } = await orc(["spy"], home, [spy], { ORC_DOMAIN: "gone" });
  assert.equal(code, 1);
  assert.match(err, /unknown domain "gone"/);
  rmSync(home, { recursive: true });
});

test("an unknown command fails", async () => {
  const { code, err } = await orc(["nope"]);
  assert.equal(code, 1);
  assert.equal(err, 'orc: unknown command "nope" (run "orc --help")');
});

test("a config error is printed without a stack trace", async () => {
  const { code, err } = await orc(["ls"], "/nonexistent");
  assert.equal(code, 1);
  assert.match(err, /^orc: invalid config\n {2}\/nonexistent\/config\.yaml: not found/);
  assert.doesNotMatch(err, /\n\s+at /);
});

test("a command that is not implemented says so, and the help leaves it out", async () => {
  const pending: Command = { name: "later", args: "", summary: "" };
  const { code, err } = await orc(["later"], EXAMPLES, [pending]);
  assert.equal(code, 1);
  assert.equal(err, 'orc: "later" is not implemented yet');
  const works: Command = { name: "now", args: "", summary: "", run: async () => {} };
  assert.match((await orc(["--help"], EXAMPLES, [pending, works])).out, /^commands:\n  now  \n\n/m);
});

test("runs a command with its arguments and the config", async () => {
  const echo: Command = {
    name: "echo",
    args: "",
    summary: "",
    run: async (args, { config, print }) => print(`${args.join(",")} ${Object.keys(config.domains)}`),
  };
  assert.deepEqual(await orc(["echo", "a", "b"], EXAMPLES, [echo]), { code: 0, out: "a,b web", err: "" });
});

test("a bug is not hidden as an OrcError", async () => {
  const run = (error: Error) => async () => {
    throw error;
  };
  const base = { name: "fail", args: "", summary: "" };
  await assert.rejects(orc(["fail"], EXAMPLES, [{ ...base, run: run(new TypeError("bug")) }]), TypeError);
  const { code } = await orc(["fail"], EXAMPLES, [{ ...base, run: run(new OrcError("expected")) }]);
  assert.equal(code, 1);
});

test("wrong arguments print the usage", async () => {
  const usage = "usage: orc new <domain> <task> [--repo R] [--prompt FILE] [--model M] [--effort LEVEL] [--board B]";
  assert.deepEqual(await orc(["new", "web"]), { code: 1, out: "", err: `orc: expected <domain> and <task>\n${usage}` });
  const { code, err } = await orc(["new", "web", "t", "--nope"]);
  assert.equal(code, 1);
  assert.match(err, /^orc: Unknown option '--nope'/);
  assert.ok(err.endsWith(usage));
  const effort = await orc(["new", "web", "t", "--effort", "ultra"]);
  assert.deepEqual(effort, { code: 1, out: "", err: `orc: --effort must be one of low, medium, high, xhigh, max\n${usage}` });
});

test("npm refuses to build orc with an old Node", () => {
  const project = join(import.meta.dirname, "..");
  assert.equal(execFileSync("npm", ["config", "get", "engine-strict"], { cwd: project, encoding: "utf8" }).trim(), "true");
});
