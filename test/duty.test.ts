import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Duty } from "../src/browser/duty.ts";

let first: Duty;
let second: Duty;

beforeEach(() => {
  const stored = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  };
  Object.defineProperty(globalThis, "localStorage", { value: localStorage, configurable: true });
  [first, second] = [new Duty("0.1"), new Duty("0.12")];
});

const onDuty = () => [first.isMine, second.isMine];

test("the sound is on until the user switches it off, for all tabs", () => {
  assert.equal(first.isOn, true);
  first.isOn = false;
  assert.equal(second.isOn, false);
  second.isOn = true;
  assert.equal(first.isOn, true);
});

test("only the tab that the user used last rings", () => {
  assert.deepEqual(onDuty(), [false, false]);
  first.take(false);
  second.take(false);
  assert.deepEqual(onDuty(), [true, false]);
  second.take(true);
  assert.deepEqual(onDuty(), [false, true]);
});

test("a tab that closes gives the duty to the next tab, and takes it from nobody", () => {
  first.take(true);
  second.giveBack();
  assert.deepEqual(onDuty(), [true, false]);
  first.giveBack();
  second.take(false);
  assert.deepEqual(onDuty(), [false, true]);
});
