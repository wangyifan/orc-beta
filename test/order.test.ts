import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { LeadOrder, SETTLE_MS } from "../src/browser/order.ts";
import { arrange } from "../src/web/shared.ts";

const list = (names: string) => [...names].map((name) => ({ name }));
const text = (items: { name: string }[]) => items.map(({ name }) => name).join("");

test("joins a saved order with the present domains", () => {
  const join = (domains: string, names: string) => text(arrange(list(domains), [...names]));
  assert.equal(join("abcd", "cadb"), "cadb");
  assert.equal(join("abcd", ""), "abcd");
  assert.equal(join("abcd", "db"), "dbac", "new domains come at the end, in the order from before");
  assert.equal(join("abcd", "xcyb"), "cbad", "a name without a domain does no harm");
  assert.equal(join("ab", "bba"), "ba");
});

/** The order that the server sends. */
let server: string;
let requests: { names: string; answer: (isSaved: boolean) => Promise<void> }[];
let redraws: number;
let order: LeadOrder;

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  server = "abc";
  requests = [];
  redraws = 0;
  order = new LeadOrder(
    (names) =>
      new Promise((resolve) => {
        const answer = async (isSaved: boolean) => {
          resolve(isSaved);
          for (let i = 0; i < 5; i++) await Promise.resolve();
        };
        requests.push({ names: names.join(""), answer });
      }),
    () => redraws++,
  );
});

const shown = () => text(order.apply(list(server)));

test("a new order shows at once, and an old overview after the save does not bring the old one back", async () => {
  order.choose([..."cab"]);
  assert.deepEqual([shown(), redraws, requests.length], ["cab", 1, 1]);
  await requests[0]!.answer(true);
  assert.equal(shown(), "cab");
  server = "cab";
  assert.equal(shown(), "cab");
  // The server has it, so a change of another device shows at once.
  server = "bca";
  assert.equal(shown(), "bca");
});

test("a save that fails brings the old order back", async () => {
  order.choose([..."cab"]);
  await requests[0]!.answer(false);
  assert.deepEqual([shown(), redraws], ["abc", 2]);
});

test("the last of several quick moves arrives last", async () => {
  order.choose([..."bac"]);
  order.choose([..."bca"]);
  order.choose([..."cba"]);
  assert.deepEqual([shown(), requests.length], ["cba", 1]);
  // The first one failed, but the last one has the whole order.
  await requests[0]!.answer(false);
  assert.deepEqual([shown(), requests.map(({ names }) => names)], ["cba", ["bac", "cba"]]);
  await requests[1]!.answer(true);
  assert.deepEqual([shown(), requests.length], ["cba", 2]);
});

test("if another device wins, its order shows after some seconds", async () => {
  order.choose([..."cab"]);
  await requests[0]!.answer(true);
  server = "bca";
  assert.equal(shown(), "cab");
  mock.timers.tick(SETTLE_MS);
  assert.deepEqual([shown(), redraws], ["bca", 3]);
});

test("a lead that comes while the server saves stands at the end", () => {
  order.choose([..."cab"]);
  assert.equal(text(order.apply(list("abcd"))), "cabd");
  assert.equal(text(order.apply(list("ac"))), "ca");
});
