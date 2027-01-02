import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { Domain } from "../src/config.ts";
import { robotFile } from "../src/state.ts";
import { Avatars } from "../src/web/avatar.ts";
import { EXTRA_PICTURES } from "../src/web/extra-pictures.ts";
import { isRobot, ROBOT_NAMES, robotPicture, Robots } from "../src/web/robots.ts";

const EXTRA_NAMES = Object.values(EXTRA_PICTURES).flatMap((colors) => Object.keys(colors));

let home: string;
let robots: Robots;
const log: string[] = [];

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "orc-robots-")));
  log.length = 0;
  restart();
});

afterEach(() => rmSync(home, { recursive: true }));

/** Forgets everything that is not in a file. */
function restart(): void {
  robots = new Robots((line) => log.push(line));
}

/** Domains by name, each with its `avatar`. */
const configOf = (avatars: Record<string, string | undefined>) => {
  const domains = Object.entries(avatars).map(([name, avatar]): [string, Domain] => {
    return [name, { name, repos: {}, copy: {}, maxWorkers: 1, checks: [], allow: [], worker: {}, avatar }];
  });
  return { home, domains: Object.fromEntries(domains) };
};
const find = async (avatars: Record<string, string | undefined>) => Object.fromEntries(await robots.find(configOf(avatars)));
const leads = (count: number, start = 0) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`d${i + start}`, undefined]));
const breakState = (domain: string, text: string) => {
  mkdirSync(dirname(robotFile(home, domain)), { recursive: true });
  writeFileSync(robotFile(home, domain), text);
};

test("the repo has a picture for each robot, and no other", () => {
  const files = readdirSync(dirname(robotPicture("builder"))).sort();
  assert.deepEqual(files, ROBOT_NAMES.map((name) => `${name}.webp`).sort());
  assert.equal(ROBOT_NAMES.length, 10);
});

test("the repo has a picture for each flower and each bird, and no other", () => {
  assert.deepEqual(Object.keys(EXTRA_PICTURES), ["flowers", "birds"]);
  for (const [set, colors] of Object.entries(EXTRA_PICTURES)) {
    const files = readdirSync(join(import.meta.dirname, "../web", set)).sort();
    assert.deepEqual(files, Object.keys(colors).map((name) => `${name}.webp`).sort());
    assert.equal(files.length, 15);
  }
});

test("no name is in two sets of pictures", () => {
  // With one name for two pictures, the first set would win.
  const names = [...ROBOT_NAMES, ...EXTRA_NAMES];
  assert.deepEqual(names.filter((name, i) => names.indexOf(name) !== i), []);
});

test("a domain file can name each flower and each bird, and the look has its color", async () => {
  const config = configOf(Object.fromEntries(EXTRA_NAMES.map((name) => [name, name])));
  const looks = await new Avatars((line) => log.push(line)).find(config);
  for (const [set, colors] of Object.entries(EXTRA_PICTURES)) {
    for (const [name, expected] of Object.entries(colors)) {
      const { avatar, color } = looks.get(name)!;
      assert.deepEqual([avatar?.content, color], [readFileSync(join(import.meta.dirname, "../web", set, `${name}.webp`)), expected], name);
    }
  }
  assert.deepEqual(log, []);
});

test("orc never chooses a flower or a bird, and one in a domain file does not change the choice", async () => {
  const named = Object.fromEntries(EXTRA_NAMES.map((name) => [`with-${name}`, name]));
  const found = await find({ ...named, ...leads(25) });
  assert.deepEqual(Object.keys(found), Object.keys(leads(25)));
  for (const [name, robot] of Object.entries(found)) {
    assert.ok(isRobot(robot), robot);
    assert.equal(readFileSync(robotFile(home, name), "utf8"), `${robot}\n`);
  }
  assert.deepEqual(readdirSync(home).filter((name) => name.startsWith("with-")), []);
  // The same leads without the flowers and the birds get the same robots.
  rmSync(home, { recursive: true });
  mkdirSync(home);
  restart();
  assert.deepEqual(await find(leads(25)), found);
  // The name of a flower or a bird in the state counts as a broken file.
  for (const name of ["poppy", "owl"]) {
    breakState("d0", `${name}\n`);
    restart();
    assert.ok(isRobot((await find(leads(25))).d0), name);
  }
});

test("ten leads get ten robots, and more leads share them evenly", async () => {
  const ten = await find(leads(10));
  assert.deepEqual(Object.values(ten).sort(), [...ROBOT_NAMES].sort());
  const all = await find(leads(25));
  for (const [name, robot] of Object.entries(ten)) assert.equal(all[name], robot);
  const counts = ROBOT_NAMES.map((robot) => Object.values(all).filter((other) => other === robot).length);
  assert.deepEqual(counts.sort(), [2, 2, 2, 2, 2, 3, 3, 3, 3, 3]);
});

test("a lead keeps its robot after a restart and after each change of the other domains", async () => {
  const { m } = await find({ m: undefined });
  for (const others of [{ a: undefined, m: undefined, z: undefined }, { m: undefined }, { a: m, m: undefined }, { ...leads(12), m: undefined }]) {
    restart();
    assert.equal((await find(others)).m, m);
  }
});

test("a robot in a domain file goes to no other lead, also if the robots repeat", async () => {
  const found = await find({ ...leads(20), named: "builder", path: "/scout.webp", none: "none", wrong: "locksmit" });
  assert.deepEqual(Object.keys(found), Object.keys(leads(20)));
  assert.ok(!Object.values(found).includes("builder"));
  assert.equal(new Set(Object.values(found)).size, 9);
  // Nobody can have a free one here, but each lead still gets a robot.
  const named = Object.fromEntries(ROBOT_NAMES.map((name) => [name, name]));
  assert.ok((await find({ ...named, last: undefined })).last);
});

test("a domain that comes back finds its robot, and no new lead has it", async () => {
  const { a, b } = await find({ a: undefined, b: undefined });
  restart();
  // "a" is away, and "b" has another picture for some time.
  const { c, d } = await find({ b: "/b.webp", c: undefined, d: undefined });
  restart();
  assert.deepEqual(await find({ a: undefined, b: undefined, c: undefined, d: undefined }), { a, b, c, d });
  assert.equal(new Set([a, b, c, d]).size, 4);
});

test("two servers that start at the same time agree", async () => {
  const other = new Robots(() => {});
  // The second one has read the config before two domains were there.
  const [all, some] = await Promise.all([robots.find(configOf(leads(8))), other.find(configOf(leads(6, 2)))]);
  for (const [name, robot] of some) assert.equal(all.get(name), robot);
  assert.equal(new Set(all.values()).size, 8);
});

test("a broken state file gets a new robot that stays", async () => {
  for (const text of ["", "robbie\n", "{", "toString", "../../web-token"]) {
    breakState("web", text);
    restart();
    const { web, shop } = await find({ web: undefined, shop: undefined });
    assert.ok(web && shop && web !== shop, text);
    assert.equal(readFileSync(robotFile(home, "web"), "utf8"), `${web}\n`);
    restart();
    assert.equal((await find({ web: undefined })).web, web);
  }
  assert.deepEqual(log, []);
});

test("a state that orc cannot write leaves the robot on the page, and the log says so one time", async () => {
  // A file in the place of the directory. A mode would not stop root.
  writeFileSync(join(home, "web"), "");
  const first = await find({ web: undefined, shop: undefined });
  assert.ok(first.web && first.shop && first.web !== first.shop);
  assert.deepEqual(await find({ a: undefined, web: undefined, shop: undefined }), { ...first, a: "watcher" });
  assert.equal(log.length, 1);
  assert.match(log[0] ?? "", /^warning: cannot save the robot of the lead "web", so it can change after a restart: /);
  // The next look saves it after the repair.
  rmSync(join(home, "web"));
  await find({ web: undefined });
  assert.equal(readFileSync(robotFile(home, "web"), "utf8"), `${first.web}\n`);
});

test("without a home that orc can read, the page shows letters", async () => {
  assert.deepEqual(await robots.find({ ...configOf({ web: undefined }), home: join(home, "none") }), new Map());
  assert.match(log.join(), /^warning: cannot choose a robot: ENOENT/);
});

test("the look has the color of the robot, but the domain file and an own picture win", async () => {
  const config = configOf({ auto: undefined, own: undefined, named: "miner", path: "/none.webp", none: "none" });
  config.domains.own!.avatarColor = "#000000";
  const looks = await new Avatars((line) => log.push(line)).find(config);
  const colors = Object.fromEntries([...looks].map(([name, { avatar, color }]) => [name, [avatar?.type, color]]));
  assert.deepEqual(colors, {
    auto: ["image/webp", "#34536a"],
    own: ["image/webp", "#000000"],
    named: ["image/webp", "#d9705f"],
    path: [undefined, undefined],
    none: [undefined, undefined],
  });
  assert.deepEqual(log, ['warning: "avatar" in domains/path.yaml: /none.webp does not exist. The page shows letters for this lead.']);
});
