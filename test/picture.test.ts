import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { Picture } from "../src/browser/picture.ts";

/** What the avatar shows. It starts with the letters. */
let shown: string;
let draws: number;
let loads: { version: string; finish: () => void; fail: () => void }[];
/** Pictures that the browser has already. */
let ready: Set<string>;
let picture: Picture<string>;

beforeEach(() => {
  [shown, draws, loads, ready] = ["letters", 0, [], new Set()];
  const load = (version: string) => {
    if (ready.has(version)) return `picture ${version}`;
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    loads.push({ version, finish: () => resolve(`picture ${version}`), fail: () => reject(new Error("no picture")) });
    return promise;
  };
  picture = new Picture(load, (loaded) => {
    shown = loaded ?? "letters";
    draws++;
  });
});

test("an avatar without a picture keeps its letters and loads nothing", () => {
  picture.update(undefined);
  assert.deepEqual([shown, draws, loads.length], ["letters", 0, 0]);
});

test("the letters stay until the picture is there", async () => {
  picture.update("a");
  await settle();
  assert.equal(shown, "letters");
  loads[0]?.finish();
  await settle();
  assert.equal(shown, "picture a");
});

test("a picture that the browser has already shows at once", () => {
  ready.add("a");
  picture.update("a");
  assert.equal(shown, "picture a");
});

test("the same version does not load or draw again", async () => {
  picture.update("a");
  loads[0]?.finish();
  await settle();
  for (let i = 0; i < 20; i++) picture.update("a");
  await settle();
  assert.deepEqual([shown, draws, loads.length], ["picture a", 1, 1]);
});

test("the letters come back if the picture fails to load, or if the config has none any more", async () => {
  ready.add("a");
  picture.update("a");
  picture.update("b");
  assert.equal(shown, "picture a", "the old picture stays while the new one loads");
  loads[0]?.fail();
  await settle();
  assert.equal(shown, "letters");
  picture.update("a");
  assert.equal(shown, "picture a");
  picture.update(undefined);
  assert.equal(shown, "letters");
});

test("a picture that comes too late does not replace a newer one", async () => {
  picture.update("a");
  picture.update("b");
  loads[1]?.finish();
  await settle();
  loads[0]?.finish();
  await settle();
  assert.equal(shown, "picture b");
  picture.update("c");
  picture.update(undefined);
  loads[2]?.fail();
  await settle();
  assert.equal(shown, "letters");
});
