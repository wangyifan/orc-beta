import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { chooseTab } from "../src/browser/tabs.ts";

beforeEach(() => {
  const stored = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  };
  Object.defineProperty(globalThis, "localStorage", { value: localStorage, configurable: true });
});

test("a link to a lead opens the tab that was open last for this lead", () => {
  assert.equal(chooseTab("web", "lead", "", true), "chat");
  assert.equal(chooseTab("web", "lead", "terminal", true), "terminal");
  assert.equal(chooseTab("ai", "lead", "", true), "chat");
  assert.equal(chooseTab("web", "lead", "", true), "terminal");
  chooseTab("web", "lead", "chat", true);
  assert.equal(chooseTab("web", "lead", "", true), "chat");
});

test("a lead that does not run opens with the chat, and the last tab stays for later", () => {
  chooseTab("web", "lead", "terminal", true);
  assert.equal(chooseTab("web", "lead", "", false), "chat");
  assert.equal(chooseTab("web", "lead", "", true), "terminal");
});

test("a lead opens at once, also if the page does not know yet whether it runs", () => {
  assert.equal(chooseTab("web", "lead", "", undefined), "chat");
  chooseTab("web", "lead", "terminal", undefined);
  assert.equal(chooseTab("web", "lead", "", undefined), "terminal");
});

test("a link to a worker opens its terminal", () => {
  assert.equal(chooseTab("web", "t", "", true), "terminal");
});

test("a worker that does not run opens with the chat, because it has no terminal", () => {
  assert.equal(chooseTab("web", "t", "", false), "chat");
});

test("a worker gets no tab until the page knows whether it runs", () => {
  assert.equal(chooseTab("web", "t", "", undefined), undefined);
});

test("an address with a tab opens this tab for a worker, and the next link does not remember it", () => {
  for (const isRunning of [true, false, undefined]) {
    for (const tab of ["chat", "terminal", "changes", "board"]) assert.equal(chooseTab("web", "t", tab, isRunning), tab);
  }
  assert.equal(chooseTab("web", "t", "", true), "terminal");
  assert.equal(chooseTab("web", "lead", "", true), "chat");
});
