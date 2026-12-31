import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { readUsage, recordAccount, recordUsage, usageFile } from "../src/usage.ts";
import { Fixture } from "./fixture.ts";

const NOW = new Date("2026-12-30T12:00:00Z");
const HOUR = 3600;
const at = (hours: number) => NOW.getTime() / 1000 + hours * HOUR;
const later = (hours: number) => new Date(NOW.getTime() + hours * HOUR * 1000);
const limits = (short?: [used: number, resets: number], week?: [used: number, resets: number]) => ({
  ...(short && { five_hour: { used_percentage: short[0], resets_at: short[1] } }),
  ...(week && { seven_day: { used_percentage: week[0], resets_at: week[1] } }),
});

let f: Fixture;

beforeEach(() => (f = new Fixture()));
afterEach(() => f.dispose());

/** Records a report. If nobody knows the account, it is the one that is logged in. */
async function report(account: string, value: ReturnType<typeof limits>, now = NOW): Promise<void> {
  const period = await recordUsage(f.home, value, now);
  if (period !== undefined) await recordAccount(f.home, period, account);
}

function used(account = "ada", now = NOW): (number | undefined)[] {
  const { five_hour: short, seven_day: week } = readUsage(f.home, account, now);
  return [short?.used, week?.used];
}

test("a report has both windows with the percentage, the reset and the time", async () => {
  assert.deepEqual(readUsage(f.home, "ada", NOW), {});
  await report("ada", { ...limits([23.5, at(2)], [41, at(90)]), spend_limit: { used_percentage: 7, resets_at: at(90) } } as object);
  const time = NOW.toISOString();
  assert.deepEqual(readUsage(f.home, "ada", NOW), { five_hour: { used: 23.5, resets: at(2), time }, seven_day: { used: 41, resets: at(90), time } });
  const periods = [{ id: time, account: "ada", five_hour: { used: 23.5, resets: at(2), time }, seven_day: { used: 41, resets: at(90), time } }];
  assert.deepEqual(JSON.parse(readFileSync(usageFile(f.home), "utf8")), { periods });
  assert.equal(statSync(usageFile(f.home)).mode & 0o777, 0o600);
});

test("an old report changes nothing, not even the time", async () => {
  await report("ada", limits([60, at(4)], [41, at(90)]));
  const before = readFileSync(usageFile(f.home), "utf8");
  // The same numbers, smaller ones, and the 5-hour window before this one.
  for (const old of [limits([60, at(4)], [41, at(90)]), limits([10, at(4)], [30, at(90)]), limits([99, at(0.5)], [39, at(90)])]) {
    await report("ada", old, later(0.1));
    assert.equal(readFileSync(usageFile(f.home), "utf8"), before);
  }
  await report("ada", limits([10, at(4)], [42, at(90)]), later(0.2));
  assert.deepEqual(used(), [60, 42], "each window has its own rule");
});

test("a new window starts again with a small number", async () => {
  await report("ada", limits([95, at(1)], [41, at(90)]));
  await report("ada", limits([2, at(6)], [42, at(90)]), later(1.5));
  assert.deepEqual(used("ada", later(1.5)), [2, 42]);
  await report("ada", limits([3, at(97)], [1, at(90 + 168)]), later(93));
  assert.deepEqual(used("ada", later(93)), [3, 1]);
  assert.equal(JSON.parse(readFileSync(usageFile(f.home), "utf8")).periods.length, 1, "the old week is gone");
});

test("a report without limits changes nothing, and one with one window keeps the other one", async () => {
  await report("ada", limits([20, at(2)], [41, at(90)]));
  const wrong = [undefined, null, {}, { five_hour: null }, { five_hour: { used_percentage: "50", resets_at: at(2) } }, { five_hour: { used_percentage: 50 } }, "x"];
  for (const value of wrong) assert.equal(await recordUsage(f.home, value as never, NOW), undefined);
  assert.deepEqual(used(), [20, 41]);
  await report("ada", limits([25, at(2)]));
  assert.deepEqual(used(), [25, 41]);
  await report("ada", limits(undefined, [43, at(90)]));
  assert.deepEqual(used(), [25, 43]);
  // The next 5-hour window, still without the week.
  await report("ada", limits([1, at(7)]), later(2.5));
  assert.deepEqual(used("ada", later(2.5)), [1, 43]);
});

test("the reset of one window can differ by some seconds", async () => {
  await report("ada", limits([20, at(2)], [41, at(90)]));
  await report("ada", limits([21, at(2) - 1], [40, at(90) + 1]));
  assert.deepEqual(used(), [21, 41]);
  assert.equal(readUsage(f.home, "ada", NOW).five_hour?.resets, at(2));
});

test("a window has no value after its reset", async () => {
  await report("ada", limits([20, at(2)], [41, at(90)]));
  assert.deepEqual(used("ada", later(1.99)), [20, 41]);
  assert.deepEqual(used("ada", later(2)), [undefined, 41]);
  assert.deepEqual(used("ada", later(90)), [undefined, undefined]);
  await report("ada", limits([99, at(2)], [99, at(90)]), later(91));
  assert.deepEqual(used("ada", later(91)), [undefined, undefined], "a report about windows that are over");
});

test("another account has its own numbers, also with a smaller use and an earlier reset", async () => {
  await report("ada", limits([80, at(4)], [90, at(90)]));
  const period = await recordUsage(f.home, limits([5, at(3)], [7, at(20)]), later(0.1));
  assert.deepEqual([used("ada"), used("bob")], [[80, 90], [undefined, undefined]], "nobody knows yet that these are of Bob");
  await recordAccount(f.home, period!, "bob");
  assert.deepEqual([used("ada"), used("bob")], [[80, 90], [5, 7]]);
  // A session from before the change shows its old numbers again, or gets the end of its last answer.
  await report("bob", limits([80, at(4)], [90, at(90)]), later(0.2));
  await report("bob", limits([81, at(4)], [91, at(90)]), later(0.2));
  assert.deepEqual([used("ada"), used("bob")], [[81, 91], [5, 7]]);
  // Ada logs in again.
  await report("ada", limits([82, at(4)], [91, at(90)]), later(0.3));
  assert.deepEqual([used("ada"), used("bob")], [[82, 91], [5, 7]]);
});

test("if the week of an account starts again before its end, the new one counts", async () => {
  await report("ada", limits([80, at(4)], [90, at(90)]));
  await report("ada", limits([1, at(5)], [1, at(80)]), later(0.1));
  assert.deepEqual(used(), [1, 1]);
  await report("ada", limits([80, at(4)], [90, at(90)]), later(0.2));
  assert.deepEqual(used(), [1, 1]);
});

test("without an answer about the account, only a new number asks again", async () => {
  const period = await recordUsage(f.home, limits([10, at(4)], [20, at(90)]), NOW);
  assert.ok(period);
  assert.equal(await recordUsage(f.home, limits([10, at(4)], [20, at(90)]), later(0.1)), undefined);
  assert.equal(await recordUsage(f.home, limits([11, at(4)], [20, at(90)]), later(0.1)), period);
  await recordAccount(f.home, period, "ada");
  await recordAccount(f.home, period, "bob");
  assert.equal(await recordUsage(f.home, limits([12, at(4)], [20, at(90)]), later(0.1)), undefined);
  assert.deepEqual([used("ada"), used("bob")], [[12, 20], [undefined, undefined]], "the first answer stays");
});

test("a broken file counts as empty", async () => {
  for (const text of ["", "{", "null", '{"periods": 1}']) {
    writeFileSync(usageFile(f.home), text);
    assert.deepEqual(used(), [undefined, undefined]);
    await report("ada", limits([10, at(4)], [20, at(90)]));
    assert.deepEqual(used(), [10, 20]);
  }
});

test("many sessions at the same time keep the largest number, and leave no other file", async () => {
  const soon = Math.floor(Date.now() / 1000) + HOUR;
  const env = { PATH: "/nonexistent", NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE, HOME: f.root, ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: "t" };
  // With a known account, no session starts a process that asks for it. That one would write its log after the test.
  await report("ada", limits([0, soon], [0, soon + 90 * HOUR]), new Date());
  const numbers = [3, 9, 1, 12, 7, 11, 2, 10, 5, 8, 4, 6];
  await Promise.all(
    numbers.map(async (n) => {
      const child = spawn(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), "statusline", f.root, f.root], { env, stdio: ["pipe", "pipe", "pipe"] });
      let output = "";
      for (const pipe of [child.stdout, child.stderr]) pipe.on("data", (chunk) => (output += chunk));
      child.stdin.end(JSON.stringify({ rate_limits: limits([n, soon], [50 - n, soon + 90 * HOUR]) }));
      const [code] = await once(child, "close");
      assert.deepEqual([code, output], [0, ""]);
    }),
  );
  const { periods } = JSON.parse(readFileSync(usageFile(f.home), "utf8"));
  assert.deepEqual([periods.length, periods[0].five_hour.used, periods[0].seven_day.used], [1, 12, 49]);
  assert.deepEqual(readdirSync(f.home).filter((name) => name.includes("usage")), ["usage.json"]);
});
