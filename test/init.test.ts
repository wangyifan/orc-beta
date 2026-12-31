import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { runGc } from "../src/gc.ts";
import { main } from "../src/main.ts";
import { readToken } from "../src/web/auth.ts";
import { Fixture } from "./fixture.ts";

const CHECKOUT = join(import.meta.dirname, "..");
const FILES = ["config.yaml", "domains/orc-config.yaml", "web-token"];

let f: Fixture;
let home: string;
beforeEach(() => {
  f = new Fixture();
  home = join(f.root, "new/.orc");
});
afterEach(() => f.dispose());

const path = (file: string) => join(home, file);
const read = (file: string) => readFileSync(path(file), "utf8");
function write(file: string, text: string): void {
  mkdirSync(dirname(path(file)), { recursive: true });
  writeFileSync(path(file), text);
}

async function orc(args: string[], env: NodeJS.ProcessEnv = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { env: { ORC_HOME: home, ...env }, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** Runs `orc init` and returns the files that it wrote. */
async function init(): Promise<string[]> {
  const { code, out, err } = await orc(["init"]);
  assert.deepEqual([code, err], [0, ""]);
  return [...out.matchAll(/^wrote +(.+)$/gm)].map(([, file = ""]) => file.slice(home.length + 1)).sort();
}

test("in an empty home, orc init writes a config that works, with the lead orc-assistant", async () => {
  assert.deepEqual(await init(), FILES);
  const { maxWorkers, domains } = loadConfig(home);
  assert.equal(maxWorkers, 4);
  assert.deepEqual(Object.keys(domains), ["orc-config"]);
  const { displayName, repos, maxWorkers: own } = domains["orc-config"]!;
  assert.deepEqual([displayName, repos, own], ["orc-assistant", { orc: CHECKOUT }, 1]);
  assert.equal((await orc(["config", "check"])).code, 0);
  assert.deepEqual(readdirSync(home).sort(), ["config.yaml", "domains", "web-token"]);
  assert.deepEqual(readdirSync(path("domains")), ["orc-config.yaml"]);
});

test("only the user can read the token, and orc init never prints it", async () => {
  const { out, err } = await orc(["init"]);
  const token = readToken(path("web-token"), home);
  assert.match(token, /^[0-9a-f]{48}$/);
  assert.equal(statSync(path("web-token")).mode & 0o777, 0o600);
  assert.ok(!`${out}${err}`.includes(token));
  assert.ok(!(await orc(["init"])).out.includes(token));
  rmSync(path("web-token"));
  assert.deepEqual(await init(), ["web-token"]);
  assert.notEqual(readToken(path("web-token"), home), token);
});

test("a second run changes nothing", async () => {
  await init();
  const look = () => FILES.map((file) => [read(file), statSync(path(file)).mtimeMs, statSync(path(file)).ino]);
  const before = look();
  const { out } = await orc(["init"]);
  assert.equal(out.match(/^was there /gm)?.length, 3);
  assert.doesNotMatch(out, /^wrote/m);
  assert.deepEqual(look(), before);
});

test("on a machine that has orc, it adds only the lead", async () => {
  write("config.yaml", "max_workers_total: 9\n");
  write("web-token", "my-own-token-of-old\n");
  write("domains/web.yaml", `name: web\nrepos: {app: ${f.repo}}\nmax_workers: 2\n`);
  assert.deepEqual(await init(), ["domains/orc-config.yaml"]);
  assert.equal(read("config.yaml"), "max_workers_total: 9\n");
  assert.equal(read("web-token"), "my-own-token-of-old\n");
  assert.deepEqual(Object.keys(loadConfig(home).domains), ["orc-config", "web"]);
});

test("it writes no second token if the config names another file", async () => {
  write("config.yaml", `max_workers_total: 9\nweb: {port: 4700, token_file: ${f.root}/token}\n`);
  assert.deepEqual(await init(), ["domains/orc-config.yaml"]);
  assert.ok(!existsSync(path("web-token")));
  const { out } = await orc(["init"]);
  assert.match(out, /^not needed .*web-token \(config\.yaml names .*\/token\)$/m);
  assert.match(out, /http:\/\/127\.0\.0\.1:4700 /);
});

test("it leaves empty and broken files alone, and works with them", async () => {
  write("config.yaml", "max_workers_total: [\n");
  write("web-token", "");
  write("domains/web.yaml", "nope\n");
  assert.deepEqual(await init(), ["domains/orc-config.yaml"]);
  assert.deepEqual([read("config.yaml"), read("web-token"), read("domains/web.yaml")], ["max_workers_total: [\n", "", "nope\n"]);
  write("domains/orc-config.yaml", "");
  assert.deepEqual(await init(), []);
  assert.equal(read("domains/orc-config.yaml"), "");
  assert.equal((await orc(["config", "check"])).code, 1);
});

test("it writes neither through a link nor over it, also if the link leads to nothing", async () => {
  const target = join(f.root, "elsewhere.yaml");
  mkdirSync(path("domains"), { recursive: true });
  for (const file of FILES) symlinkSync(target, path(file));
  assert.deepEqual(await init(), []);
  assert.ok(!existsSync(target));
  writeFileSync(target, "mine\n");
  assert.deepEqual(await init(), []);
  for (const file of FILES) assert.ok(lstatSync(path(file)).isSymbolicLink() && readlinkSync(path(file)) === target);
  assert.equal(readFileSync(target, "utf8"), "mine\n");
});

test("an agent cannot run it, and it takes no arguments", async () => {
  for (const session of ["orc-config/lead", "web/t"]) {
    const [ORC_DOMAIN, ORC_SESSION] = session.split("/");
    const { code, err } = await orc(["init"], { ORC_DOMAIN, ORC_SESSION });
    assert.deepEqual([code, err], [1, "orc: only the user can write the first files of the config"]);
  }
  assert.deepEqual(await orc(["init", "now"]), { code: 1, out: "", err: "orc: expected no arguments\nusage: orc init" });
  assert.ok(!existsSync(home));
});

test("a problem of the disk is an error without a stack trace", async () => {
  writeFileSync(join(f.root, "new"), "");
  const { code, err } = await orc(["init"]);
  assert.equal(code, 1);
  assert.match(err, /^orc: cannot write .*config\.yaml: ENOTDIR/);
});

test("without a domain, the error of each other command names orc init", async () => {
  assert.match((await orc(["ls"])).err, /config\.yaml: not found\n.*domains: not found\n\(.*"orc init" writes the missing files\)$/);
  write("config.yaml", "max_workers_total: 4\n");
  mkdirSync(path("domains"));
  assert.match((await orc(["ls"])).err, /no domain files .*\n.*"orc init"/);
  write("domains/web.yaml", "name: web\n");
  assert.doesNotMatch((await orc(["ls"])).err, /orc init/);
});

test("the directory of orc can be an unpacked archive, but the repo of another domain cannot", async () => {
  const archive = join(f.root, "archive");
  mkdirSync(archive);
  await init();
  write("domains/orc-config.yaml", `name: orc-config\nrepos: {orc: ${archive}}\nmax_workers: 1\n`);
  assert.equal((await orc(["config", "check"])).code, 0);

  f.addDomain("orc-config", { orc: archive });
  assert.match(await f.run(runGc, "--dry-run"), /no orphans/);
  f.domains.web!.repos = { app: archive };
  await assert.rejects(f.run(runGc, "--dry-run"), /not a git repository/);

  write("domains/web.yaml", `name: web\nrepos: {app: ${archive}}\nmax_workers: 1\n`);
  assert.match((await orc(["config", "check"])).err, /has 1 problem\n.*domains\/web\.yaml: "repos\.app": .*archive is not a git repo/);
  rmSync(path("domains/web.yaml"));
  rmSync(archive, { recursive: true });
  assert.match((await orc(["config", "check"])).err, /"repos\.orc": .*archive does not exist/);
});
