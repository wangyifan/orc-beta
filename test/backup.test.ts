import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test as nodeTest } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

const SCRIPT = join(import.meta.dirname, "../scripts/backup.sh");
const SNAPSHOT = /^\d{4}-\d\d-\d\d_\d{6}$/;
const missing = ["rsync", "flock"].filter((program) => spawnSync(program, ["--version"]).error);
const test = (name: string, run: () => void | Promise<void>) =>
  nodeTest(name, { skip: missing.length > 0 && `${missing.join(" and ")} not installed` }, run);

let root: string;
let home: string;
let target: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "orc backup-")));
  home = join(root, "a home");
  target = join(root, "the target");
  mkdirSync(target, { mode: 0o700 });
  mkdirSync(join(root, "bin"));
  env = { ...process.env, HOME: root, ORC_HOME: home, PATH: `${join(root, "bin")}:${process.env.PATH}` };
  put("config.yaml", "max_workers_total: 6\n");
  put("memory/web/fact.md", "old\n");
  put("web/state/lead.json", "{}\n");
  put("web/worktrees/task/app/file.txt", "of a repo\n");
});

afterEach(() => rmSync(root, { recursive: true }));

function put(path: string, text: string): void {
  const file = join(home, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function backup(...args: string[]) {
  return spawnSync(SCRIPT, args.length > 0 ? args : [target], { cwd: root, env, encoding: "utf8" });
}

/** Makes a snapshot and returns its name. */
function snapshot(): string {
  const { status, stdout, stderr } = backup();
  assert.equal(status, 0, stderr);
  assert.equal(stderr, "");
  assert.match(stdout, /^\d{4}-\d\d-\d\d_\d{6}: \S+ new, \d+ of at most 30 snapshots\n$/);
  return stdout.slice(0, stdout.indexOf(":"));
}

function refused(result: { status: number | null; stdout: string; stderr: string }, message: RegExp): void {
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, message);
  assert.equal(result.stdout, "");
}

/** Puts a script before the real rsync. `$rsync` is the real one. */
function fakeRsync(script: string): void {
  const real = spawnSync("sh", ["-c", "command -v rsync"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(root, "bin/rsync"), `#!/bin/sh\nrsync='${real}'\n${script}\n`, { mode: 0o755 });
}

const read = (name: string, path: string) => readFileSync(join(target, name, path), "utf8");
const inode = (name: string, path: string) => statSync(join(target, name, path)).ino;
const invent = (name: string) => mkdirSync(join(target, name));

test("two snapshots share the files that did not change", () => {
  const first = snapshot();
  put("memory/web/fact.md", "a new text\n");
  const second = snapshot();
  assert.deepEqual(readdirSync(target).sort(), [first, second]);
  assert.equal(inode(first, "config.yaml"), inode(second, "config.yaml"));
  assert.equal(read(first, "memory/web/fact.md"), "old\n");
  assert.equal(read(second, "memory/web/fact.md"), "a new text\n");
});

test("a change of the same size in the same second is in the next snapshot", () => {
  const file = join(home, "memory/web/fact.md");
  utimesSync(file, 1_700_000_000.25, 1_700_000_000.25);
  const first = snapshot();
  writeFileSync(file, "new\n");
  utimesSync(file, 1_700_000_000.75, 1_700_000_000.75);
  assert.equal(read(snapshot(), "memory/web/fact.md"), "new\n");
  assert.equal(read(first, "memory/web/fact.md"), "old\n");
});

test("the worktrees are left out, and the rights of the files stay", () => {
  put("web-token", "secret\n");
  chmodSync(join(home, "web-token"), 0o600);
  put("web/files/worktrees/note.txt", "not a worktree of orc\n");
  const name = snapshot();
  assert.ok(!existsSync(join(target, name, "web/worktrees")));
  assert.equal(read(name, "web/files/worktrees/note.txt"), "not a worktree of orc\n");
  assert.equal(statSync(join(target, name, "web-token")).mode & 0o777, 0o600);
});

test("without ORC_HOME, the source is ~/.orc", () => {
  delete env.ORC_HOME;
  refused(backup(), /home of orc does not exist: .*\/\.orc/);
  symlinkSync(home, join(root, ".orc"));
  assert.equal(read(snapshot(), "memory/web/fact.md"), "old\n");
});

test("a missing target is an error, and the script does not create it", () => {
  const gone = join(root, "no disk/orc-backups");
  refused(backup(gone), /orc-backups does not exist.*create the directory one time/);
  assert.ok(!existsSync(dirname(gone)));
  refused(backup("--help"), /does not exist/);
  refused(backup(target, "more"), /usage: backup\.sh <directory>/);
});

test("a target inside of the home is an error", () => {
  const inside = join(home, "backups");
  mkdirSync(inside, { mode: 0o700 });
  symlinkSync(inside, join(root, "link"));
  refused(backup(join(root, "link")), /inside of the home/);
  assert.deepEqual(readdirSync(inside), []);
});

test("a failed copy deletes no snapshot and makes none", () => {
  for (let day = 1; day <= 31; day++) invent(`2020-01-${String(day).padStart(2, "0")}_000000`);
  fakeRsync('"$rsync" "$@"; exit 23');
  refused(backup(), /rsync failed with exit code 23/);
  const names = readdirSync(target);
  assert.equal(names.filter((name) => SNAPSHOT.test(name)).length, 31);
  assert.equal(names.filter((name) => name.endsWith(".partial")).length, 1);

  // The next run removes the incomplete copy, also if a directory in it is read-only.
  chmodSync(join(target, names.find((name) => name.endsWith(".partial")) ?? "", "memory"), 0o500);
  rmSync(join(root, "bin/rsync"));
  snapshot();
  assert.ok(readdirSync(target).every((name) => SNAPSHOT.test(name)));
});

test("a file that vanishes during the copy is no failure", () => {
  fakeRsync('"$rsync" "$@"; exit 24');
  assert.equal(read(snapshot(), "memory/web/fact.md"), "old\n");
});

test("31 snapshots become 30, and all other files stay", () => {
  for (let day = 1; day <= 30; day++) invent(`2020-01-${String(day).padStart(2, "0")}_000000`);
  const others = ["2019-01-01", "2019-01-01_000000.old", "2019-01-01_0000000", "notes", "notes.partial"];
  for (const name of others) invent(name);
  writeFileSync(join(target, "2019-01-01_000000"), "a file\n");
  symlinkSync(home, join(target, "2019-01-02_000000"));
  const name = snapshot();
  const names = readdirSync(target);
  assert.ok(names.includes(name) && names.includes("2020-01-02_000000"));
  assert.ok(!names.includes("2020-01-01_000000"));
  assert.equal(names.length, 30 + others.length + 2);
  assert.equal(readFileSync(join(home, "config.yaml"), "utf8"), "max_workers_total: 6\n");
});

test("after a change of the clock, the new snapshot stays", () => {
  for (let day = 1; day <= 30; day++) invent(`2999-01-${String(day).padStart(2, "0")}_000000`);
  const name = snapshot();
  const names = readdirSync(target);
  assert.ok(names.includes(name));
  assert.equal(names.length, 30);
});

test("a second run at the same time stops and leaves the first one alone", async () => {
  fakeRsync(`touch '${root}/started'; while [ ! -e '${root}/go' ]; do sleep 0.05; done; exec "$rsync" "$@"`);
  const first = spawn(SCRIPT, [target], { env, stdio: "ignore" });
  const ended = new Promise((resolve) => first.on("exit", resolve));
  try {
    while (!existsSync(join(root, "started"))) await sleep(20);
    refused(backup(), /another backup .* is running/);
  } finally {
    writeFileSync(join(root, "go"), "");
  }
  assert.equal(await ended, 0);
  const names = readdirSync(target);
  assert.equal(names.length, 1);
  assert.equal(read(names[0] ?? "", "memory/web/fact.md"), "old\n");
});

test("the script warns if other users can open the target", () => {
  chmodSync(target, 0o750);
  const { status, stderr } = backup();
  assert.equal(status, 0);
  assert.match(stderr, /warning: other users can open .*chmod 700/);
});
