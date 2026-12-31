import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { MinimapChoice } from "../src/browser/minimap-button.ts";

let stored: Map<string, string>;

beforeEach(() => {
  stored = new Map();
  const localStorage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) };
  define({ value: localStorage });
});

function define(descriptor: PropertyDescriptor): void {
  Object.defineProperty(globalThis, "localStorage", { ...descriptor, configurable: true });
}

test("the minimap is on without a choice, and with a stored value that is not one of orc", () => {
  assert.equal(new MinimapChoice().isOn, true);
  for (const value of ["", "Off", "false", "null"]) {
    stored.set("minimap", value);
    const choice = new MinimapChoice();
    assert.equal(choice.isOn, true);
    choice.toggle();
    assert.equal(stored.get("minimap"), "off");
  }
});

test("a click switches the minimap for all tabs, and a new page has the same choice", () => {
  const [first, second] = [new MinimapChoice(), new MinimapChoice()];
  first.toggle();
  assert.deepEqual([first.isOn, second.isOn, new MinimapChoice().isOn], [false, false, false]);
  second.toggle();
  assert.deepEqual([first.isOn, second.isOn, new MinimapChoice().isOn], [true, true, true]);
});

test("if the browser blocks localStorage, the minimap is on, and a click still works in this page", () => {
  define({
    get() {
      throw new Error("SecurityError");
    },
  });
  const choice = new MinimapChoice();
  assert.equal(choice.isOn, true);
  choice.toggle();
  assert.equal(choice.isOn, false);
  choice.toggle();
  assert.equal(choice.isOn, true);
});
