import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type Account, PresentAccount } from "../src/account.ts";
import { accountTexts, limitTexts } from "../src/browser/usage.ts";
import { recordAccount, recordUsage } from "../src/usage.ts";
import type { UsageView } from "../src/web/api.ts";
import type { Avatars } from "../src/web/avatar.ts";
import { Live, updatePages } from "../src/web/live.ts";
import { withFastClock } from "./clock.ts";
import { Fixture } from "./fixture.ts";

process.env.TZ = "America/Los_Angeles";

/** A Wednesday, 16:00 in Los Angeles. */
const NOW = new Date("2026-12-31T00:00:00Z");
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const windowOf = (used: number, seconds: number) => ({ used, resets: NOW.getTime() / 1000 + seconds, time: "2026-12-30T23:12:40Z" });
const rows = (windows: UsageView["windows"]) => limitTexts({ email: "ada@example.com", windows }, NOW);

test("each limit is a row with its number and its reset in the time zone of the browser", () => {
  const [short, week] = rows({ five_hour: windowOf(42, 90 * MINUTE), seven_day: windowOf(18, 42 * HOUR) });
  assert.deepEqual(short, {
    label: "5h",
    percent: 42,
    level: "low",
    number: "42%",
    resets: "resets 17:30",
    tooltip: "5-hour usage of Claude: 42%\nResets on Wednesday, December 30, 2026 at 17:30\norc got this number on Wednesday, December 30, 2026 at 15:12",
    spoken: "5-hour usage 42%, resets at 17:30",
  });
  assert.deepEqual([week?.label, week?.number, week?.resets, week?.spoken], ["1w", "18%", "resets Fri", "Weekly usage 18%, resets on Friday"]);
  assert.match(week?.tooltip ?? "", /^Weekly usage of Claude: 18%\nResets on Friday, January 1, 2027 at 10:00\n/);
});

test("a reset within 24 hours has a time, and a later one a day", () => {
  const reset = (seconds: number) => rows({ seven_day: windowOf(18, seconds) })[1]?.resets;
  assert.equal(reset(8 * HOUR), "resets 00:00", "midnight");
  assert.equal(reset(24 * HOUR - 1), "resets 15:59");
  assert.equal(reset(24 * HOUR), "resets Thu");
  assert.equal(reset(6 * 24 * HOUR), "resets Tue");
  assert.equal(reset(-1), "resets 15:59", "the server has not removed the window yet");
});

test("a row without a number has a dash and says why", () => {
  const [short, week] = rows({ seven_day: windowOf(18, HOUR) });
  assert.deepEqual([short?.label, short?.percent, short?.level, short?.number, short?.resets], ["5h", undefined, undefined, "–", ""]);
  assert.equal(short?.spoken, "5-hour usage: no number yet");
  assert.match(short?.tooltip ?? "", /since the last reset or the last change of the account/);
  assert.equal(week?.number, "18%");
  assert.deepEqual(rows({}).map(({ label, number }) => [label, number]), [["5h", "–"], ["1w", "–"]]);
});

test("the number has no fraction", () => {
  const percents = [0, 0.4, 41.6, 89.4, 89.5, 100].map((used) => rows({ five_hour: windowOf(used, HOUR) })[0]?.percent);
  assert.deepEqual(percents, [0, 0, 42, 89, 90, 100]);
});

test("the color follows the number that the row shows", () => {
  const levels = [0, 79, 79.4, 79.5, 80, 89.4, 89.5, 90, 100].map((used) => {
    const row = rows({ five_hour: windowOf(used, HOUR) })[0];
    return [row?.number, row?.level];
  });
  assert.deepEqual(levels, [
    ["0%", "low"],
    ["79%", "low"],
    ["79%", "low"],
    ["80%", "high"],
    ["80%", "high"],
    ["89%", "high"],
    ["90%", "full"],
    ["90%", "full"],
    ["100%", "full"],
  ]);
});

test("the plan is a word, and an unknown one stays as it is", () => {
  const plan = (id?: string) => accountTexts({ email: "ada@example.com", plan: id, windows: {} }).plan;
  assert.deepEqual(["pro", "max", "max_5x", "max_20x", "ultra", "team", "enterprise"].map(plan), ["Pro", "Max", "Max 5x", "Max 20x", "Ultra", "Team", "Enterprise"]);
  assert.deepEqual([plan("max_50x"), plan("constructor"), plan()], ["max_50x", "constructor", undefined]);
  assert.equal(accountTexts({ email: "ada@example.com", plan: "max", windows: {} }).tooltip, "Claude account: ada@example.com · Max");
  assert.equal(accountTexts({ email: "ada@example.com", windows: {} }).tooltip, "Claude account: ada@example.com");
});

let f: Fixture;
let live: Live;
let answer: Account | undefined;
let questions: number;
let time: number;
const pages: EventEmitter[] = [];

beforeEach(() => {
  f = new Fixture();
  [answer, questions, time] = [undefined, 0, 1_000_000];
  const account = new PresentAccount(
    async () => {
      questions++;
      return answer;
    },
    () => time,
  );
  live = new Live(() => f, { find: async () => new Map() } as unknown as Avatars, f.config.web, account);
});

afterEach(() => {
  for (const page of pages.splice(0)) page.emit("close");
  // The loop looks at its pages once more.
  updatePages();
  f.dispose();
});

/** Opens a page and returns what it has got about the bar. */
function openPage(): (UsageView | null)[] {
  const got: (UsageView | null)[] = [];
  const write = (text: string) => {
    if (text.startsWith("event: usage\n")) got.push(JSON.parse(text.slice(text.indexOf("data: ") + 6)));
    return true;
  };
  const page = Object.assign(new EventEmitter(), { writeHead: () => {}, write });
  pages.push(page);
  live.add(page as unknown as ServerResponse);
  return got;
}

async function update(): Promise<void> {
  updatePages();
  await sleep(50);
}

test("the pages get the account and its numbers, without the key, and only after a change", async () => {
  answer = { key: "key-of-ada", email: "ada@example.com", plan: "max_20x" };
  const resets = Math.floor(Date.now() / 1000) + HOUR;
  const id = await recordUsage(f.home, { five_hour: { used_percentage: 42, resets_at: resets } });
  await recordAccount(f.home, id ?? "", "key-of-ada");
  const [one, two] = [openPage(), openPage()];
  await sleep(50);
  await update();
  assert.equal(one.length, 1);
  assert.deepEqual([one[0]?.email, one[0]?.plan, one[0]?.windows.five_hour?.used, one[0]?.windows.seven_day], ["ada@example.com", "max_20x", 42, undefined]);
  assert.doesNotMatch(JSON.stringify(one), /key/);
  for (let i = 0; i < 3; i++) await update();
  assert.deepEqual([one.length, two.length, questions], [1, 1, 1], "no change");

  await recordUsage(f.home, { five_hour: { used_percentage: 43, resets_at: resets } });
  await update();
  assert.deepEqual([one.length, one[1]?.windows.five_hour?.used], [2, 43]);

  answer = { key: "key-of-bob", email: "bob@example.com" };
  time += 60_000;
  await update();
  await update();
  assert.deepEqual(one.at(-1), { email: "bob@example.com", windows: {} }, "the numbers of the old account are gone");
  assert.deepEqual(two, one);
  assert.equal(questions, 2);
});

test("no account is not the same as no answer yet", async () => {
  const got = openPage();
  await sleep(20);
  assert.deepEqual(got, [], "the page keeps what it shows");
  await update();
  await update();
  assert.deepEqual(got, [null]);
  answer = { key: "key-of-ada", email: "ada@example.com" };
  time += 60_000;
  await update();
  await update();
  assert.deepEqual(got.at(-1), { email: "ada@example.com", windows: {} });
  // The computer slept for an hour.
  time += 3_600_000;
  const late = openPage();
  assert.deepEqual([got.length, late], [2, []]);
});

test("without an open page, nobody asks for the account", () => withFastClock(async () => {
  openPage();
  await update();
  assert.equal(questions, 1);
  for (const page of pages.splice(0)) page.emit("close");
  time += 3_600_000;
  await update();
  await sleep(1100);
  assert.equal(questions, 1);
}));
