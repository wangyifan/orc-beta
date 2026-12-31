import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { isLocked, tryLock, withLock } from "../src/lock.ts";

// These tests use the real kernel, so they check the lock of the system that they run on.
const CHILD = join(import.meta.dirname, "lock-child.ts");
let home: string;

beforeEach(() => (home = realpathSync(mkdtempSync(join(tmpdir(), "orc-lock-")))));
afterEach(() => rmSync(home, { recursive: true }));

const start = (...args: string[]) => spawn(process.execPath, [CHILD, ...args], { stdio: ["ignore", "pipe", "inherit"] });

test("one process has a lock at a time", async () => {
  const children = Array.from({ length: 4 }, () => start("fight", home, "25"));
  const codes = await Promise.all(children.map(async (child) => (await once(child, "exit"))[0]));
  assert.deepEqual(codes, [0, 0, 0, 0]);
  assert.equal(readFileSync(join(home, "rounds"), "utf8").length, 100);
});

test("a lock goes away with its process, also after kill -9", async () => {
  for (let i = 0; i < 5; i++) {
    const child = start("hold", home);
    await once(child.stdout, "data");
    assert.equal(await isLocked(home, "fight"), true);
    assert.equal(await tryLock(home, "fight"), undefined);
    child.kill("SIGKILL");
    await once(child, "exit");
    assert.equal(await isLocked(home, "fight"), false);
    const unlock = await tryLock(home, "fight");
    assert.ok(unlock);
    await unlock();
  }
});

test("a lock also works inside of one process, and has a home and a name", async () => {
  mkdirSync(join(home, "other"));
  const unlock = await tryLock(home, "a");
  assert.ok(unlock);
  assert.equal(await tryLock(home, "a"), undefined);
  for (const [otherHome, name] of [[home, "b"], [join(home, "other"), "a"]] as const) {
    const other = await tryLock(otherHome, name);
    assert.ok(other);
    await other();
  }
  let waited = false;
  const waiting = withLock(home, "a", async () => (waited = true));
  assert.equal(waited, false);
  await unlock();
  await waiting;
  assert.equal(await isLocked(home, "a"), false);
});

test("the program that a process starts does not keep its lock", async () => {
  const unlock = await tryLock(home, "a");
  const child = spawn("sleep", ["60"]);
  await once(child, "spawn");
  await unlock?.();
  assert.equal(await isLocked(home, "a"), false);
  child.kill();
});

test("the address on Linux stays the same, because an old daemon can still run", { skip: process.platform !== "linux" }, async () => {
  const unlock = await tryLock("/home/u/.orc", `test-${process.pid}`);
  const hash = createHash("sha256").update("/home/u/.orc").digest("hex").slice(0, 16);
  const socket = connect(`\0orc-${hash}-test-${process.pid}`);
  await once(socket, "connect");
  socket.destroy();
  await unlock?.();
});
