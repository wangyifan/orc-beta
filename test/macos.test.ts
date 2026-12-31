import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { isFileLocked, type LockFiles, O_EXLOCK, O_SHLOCK, realPath, rotateServiceLogs, tryFileLock, wordsOfProcess } from "../src/macos.ts";

let home: string;
beforeEach(() => (home = realpathSync(mkdtempSync(join(tmpdir(), "orc-macos-")))));
afterEach(() => rmSync(home, { recursive: true }));

/** Locks as open(2) of macOS describes them: many shared ones or a single exclusive one for a file. */
class FakeKernel implements LockFiles {
  readonly held = new Map<number, { file: string; exclusive: boolean }>();
  readonly files = new Set<string>();
  keepsLocks = true;
  private next = 100;

  openSync = (file: string, flags: number): number => {
    if (!this.files.has(file) && !(flags & constants.O_CREAT)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    assert.ok(flags & constants.O_NONBLOCK, "without this flag, open(2) waits and stops the process");
    assert.ok(flags & (O_EXLOCK | O_SHLOCK));
    this.files.add(file);
    const exclusive = Boolean(flags & O_EXLOCK);
    const others = [...this.held.values()].filter((lock) => lock.file === file);
    if (this.keepsLocks && others.some((lock) => exclusive || lock.exclusive)) {
      throw Object.assign(new Error("EAGAIN"), { code: "EAGAIN" });
    }
    this.held.set(this.next, { file, exclusive });
    return this.next++;
  };

  closeSync = (fd: number): void => void assert.ok(this.held.delete(fd));
}

test("a file lock has one holder, and a look at it takes nothing", async () => {
  const kernel = new FakeKernel();
  assert.equal(isFileLocked(home, "daemon", kernel), false);
  assert.equal(kernel.files.size, 0, "a look creates no file");
  const unlock = await tryFileLock(home, "daemon", kernel);
  assert.ok(unlock);
  assert.deepEqual([...kernel.files], [join(home, ".locks/daemon")]);
  assert.equal(isFileLocked(home, "daemon", kernel), true);
  assert.equal(await tryFileLock(home, "daemon", kernel), undefined);
  assert.equal(kernel.held.size, 1);
  await unlock();
  assert.equal(isFileLocked(home, "daemon", kernel), false);
  assert.equal(kernel.held.size, 0);
  assert.ok(kernel.files.has(join(home, ".locks/daemon")), "the file stays, because the lock belongs to it");
});

test("a look of another process does not look like a lock", async () => {
  const kernel = new FakeKernel();
  await (await tryFileLock(home, "daemon", kernel))?.();
  const look = kernel.openSync(join(home, ".locks/daemon"), O_SHLOCK | constants.O_NONBLOCK);
  setTimeout(() => kernel.closeSync(look), 2);
  const unlock = await tryFileLock(home, "daemon", kernel);
  assert.ok(unlock);
});

test("a file system without locks is an error, and not a lock for everybody", async () => {
  const kernel = new FakeKernel();
  kernel.keepsLocks = false;
  await assert.rejects(tryFileLock(home, "daemon", kernel), /its file system has no locks/);
  assert.equal(kernel.held.size, 0);
  const refused = { ...kernel, openSync: () => { throw Object.assign(new Error("EOPNOTSUPP"), { code: "EOPNOTSUPP" }); } };
  await assert.rejects(tryFileLock(home, "daemon", refused), /EOPNOTSUPP/);
});

test("a lock does not create the home, so a wrong ORC_HOME is an error as on Linux", async () => {
  const missing = join(home, "missing");
  await assert.rejects(tryFileLock(missing, "daemon"), /^Error: ENOENT/);
  assert.equal(isFileLocked(missing, "daemon"), false);
  assert.ok(!existsSync(missing));
});

test("the words of a process come from ps, with the environment", async () => {
  const calls: string[][] = [];
  const words = await wordsOfProcess("42", async (program, args) => {
    calls.push([program, ...args]);
    return { code: 0, stdout: "tmux -u attach-session -t =t PATH=/bin ORC_WEB_TERMINAL=1 A=b\n", stderr: "" };
  });
  assert.deepEqual(calls, [["/bin/ps", "-E", "-w", "-w", "-o", "command=", "-p", "42"]]);
  assert.ok(words.includes("ORC_WEB_TERMINAL=1"));
});

test("a path gets the spelling of the disk", () => {
  mkdirSync(join(home, "Repo"));
  symlinkSync(join(home, "Repo"), join(home, "link"));
  assert.equal(realPath(join(home, "link")), join(home, "Repo"));
  assert.equal(realPath(join(home, "missing/x")), join(home, "missing/x"));
  if (existsSync(join(home, "rePO"))) assert.equal(realPath(join(home, "rePO")), join(home, "Repo"));
});

test("a large log moves away, and a service that has it open writes on", () => {
  mkdirSync(join(home, "logs"));
  const log = join(home, "logs/web.log");
  writeFileSync(log, "0123456789");
  rotateServiceLogs(home, 10);
  assert.ok(!existsSync(`${log}.1`));
  appendFileSync(log, "x");
  rotateServiceLogs(home, 10);
  assert.equal(readFileSync(`${log}.1`, "utf8"), "0123456789x");
  assert.equal(statSync(log).size, 0);
  assert.ok(!existsSync(join(home, "logs/daemon.log")));
});
