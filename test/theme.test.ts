import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { ThemeChoice } from "../src/browser/theme.ts";

const DARK = true;
const LIGHT = false;

let stored: Map<string, string>;

beforeEach(() => {
  stored = new Map();
  const localStorage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) };
  define("localStorage", { value: localStorage });
});

function define(name: string, descriptor: PropertyDescriptor): void {
  Object.defineProperty(globalThis, name, { ...descriptor, configurable: true });
}

function blockStorage(): void {
  define("localStorage", {
    get() {
      throw new Error("SecurityError");
    },
  });
}

let runs = 0;

/** Runs the script of the first paint. Returns the theme that it sets, or "" if it leaves the page to the system. */
async function early(): Promise<string> {
  const style = { colorScheme: "" };
  define("document", { value: { documentElement: { style } } });
  // A new address, because Node runs each module only once.
  const path = `../src/browser/theme-early.ts?${runs++}`;
  await import(path);
  return style.colorScheme;
}

test("without a choice, the page follows the system", async () => {
  const choice = new ThemeChoice();
  assert.equal(choice.value, undefined);
  assert.deepEqual([choice.shown(DARK), choice.shown(LIGHT)], ["dark", "light"]);
  assert.equal(await early(), "");
});

for (const theme of ["dark", "light"] as const) {
  test(`the choice "${theme}" wins over the system, also before the first paint`, async () => {
    stored.set("theme", theme);
    const choice = new ThemeChoice();
    assert.deepEqual([choice.shown(DARK), choice.shown(LIGHT)], [theme, theme]);
    assert.equal(await early(), theme);
  });
}

test("a click changes the theme that shows, for all tabs, and the choice stays if the system changes", () => {
  const [first, second] = [new ThemeChoice(), new ThemeChoice()];
  first.toggle(DARK);
  assert.deepEqual([first.value, second.value], ["light", "light"]);
  second.toggle(DARK);
  assert.deepEqual([first.shown(DARK), first.shown(LIGHT)], ["dark", "dark"]);
});

test("a broken value counts as no choice, and the next click repairs it", async () => {
  for (const value of ["", "Dark", "blue", "null"]) {
    stored.set("theme", value);
    const choice = new ThemeChoice();
    assert.equal(choice.value, undefined);
    assert.equal(choice.shown(LIGHT), "light");
    assert.equal(await early(), "");
    choice.toggle(LIGHT);
    assert.equal(stored.get("theme"), "dark");
  }
});

test("if the browser blocks localStorage, the page follows the system, and a click still works in this page", async () => {
  blockStorage();
  const choice = new ThemeChoice();
  assert.deepEqual([choice.shown(DARK), choice.shown(LIGHT)], ["dark", "light"]);
  assert.equal(await early(), "");
  choice.toggle(DARK);
  assert.deepEqual([choice.shown(DARK), choice.shown(LIGHT)], ["light", "light"]);
  choice.toggle(DARK);
  assert.equal(choice.shown(LIGHT), "dark");
});
