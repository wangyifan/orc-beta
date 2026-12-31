import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { isUnread, noteResults } from "../src/browser/results.ts";
import type { Overview, SessionView } from "../src/web/api.ts";

let stored: Map<string, string>;

/** A new browser. */
function clearStorage(): void {
  stored = new Map();
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
    key: (i: number) => [...stored.keys()][i] ?? null,
    get length() {
      return stored.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", { value: localStorage, configurable: true });
}
beforeEach(clearStorage);

const time = (minute: number) => `2026-12-28T10:${String(minute).padStart(2, "0")}:00.000Z`;
const session = (name: string, more: Partial<SessionView>): SessionView => ({
  ...{ id: `web/${name}`, name, role: name === "lead" ? "lead" : "worker", status: "working", user: false, held: 0 },
  ...more,
});
const done = (minute: number): Partial<SessionView> => ({ status: "done", changed: time(minute), result: { time: time(minute), message: "ok" } });
const overview = (lead: Partial<SessionView>, workers: Record<string, Partial<SessionView>> = {}): Overview => {
  const views = Object.entries(workers).map(([name, more]) => session(name, more));
  return { daemon: true, proposals: 0, domains: [{ name: "web", maxWorkers: 2, mail: 0, lead: session("lead", lead), workers: views }] };
};
const unread = ({ domains: [domain] }: Overview) => [domain!.lead!, ...domain!.workers].filter(isUnread).map(({ name }) => name);

/** The page gets an overview. Returns what is not read. */
function show(present: Overview, seen?: string): string[] {
  noteResults(present, seen);
  return unread(present);
}

test("in a new browser, everything that is done counts as read, and the next result does not", () => {
  assert.deepEqual(show(overview(done(1), { a: done(2), b: {} })), []);
  assert.deepEqual(show(overview(done(1), { a: done(2), b: done(3) })), ["b"]);
  assert.deepEqual(show(overview(done(4), { a: done(2), b: done(3) })), ["lead", "b"], "the same rule for leads and workers");
  // The page was closed in the meantime.
  assert.deepEqual(show(overview(done(4), { a: done(5), b: done(3) })), ["lead", "a", "b"]);
});

test("a result is read as soon as its page is in front of the user", () => {
  show(overview({}, { a: {} }));
  assert.deepEqual(show(overview(done(1), { a: done(1) })), ["lead", "a"]);
  assert.deepEqual(show(overview(done(1), { a: done(1) }), "web/lead"), ["a"]);
  assert.deepEqual(show(overview(done(1), { a: done(1) })), ["a"], "it stays read on another page");
  assert.deepEqual(show(overview({}, { a: {} }), "web/a"), []);
  assert.deepEqual(show(overview({}, { a: done(2) }), "web/a"), [], "the turn ended in front of the user");
  assert.deepEqual(show(overview({}, { a: done(3) }), "web/lead"), ["a"]);
});

test("a result that nobody has read stays new when the session becomes idle, and a read one does not come back", () => {
  show(overview({}));
  const { result } = done(1);
  const idle = { status: "waiting", reason: "idle", changed: time(9), result } as const;
  assert.deepEqual(show(overview(done(1))), ["lead"]);
  assert.deepEqual(show(overview({ status: "starting", changed: time(8), result })), [], "the ring shows that it starts");
  assert.deepEqual(show(overview(idle)), ["lead"]);
  assert.deepEqual(show(overview(idle), "web/lead"), []);
  assert.deepEqual(show(overview({ ...idle, changed: time(12) })), []);
  // Idle without a result, for example after an interrupt.
  assert.deepEqual(show(overview({ ...idle, result: undefined })), []);
});

test("a question or an error hides a result that is not read", () => {
  show(overview({}));
  const { result } = done(1);
  for (const reason of ["input", "permission", "error"] as const) assert.deepEqual(show(overview({ status: "waiting", reason, result })), []);
  assert.deepEqual(show(overview(done(1))), ["lead"]);
});

test("a tab with an old overview does not take the mark of another tab back", () => {
  show(overview(done(1)));
  show(overview(done(5)), "web/lead");
  assert.deepEqual(show(overview(done(1)), "web/lead"), []);
  assert.deepEqual(show(overview(done(5))), []);
});

test("a session that is removed leaves the storage, and other keys stay", () => {
  stored.set("tab:web", "chat");
  show(overview(done(1), { a: done(1), b: done(1) }));
  assert.equal(stored.size, 5);
  show(overview(done(1), { b: done(1) }));
  assert.deepEqual([...stored.keys()].sort(), ["read", "read:web/b", "read:web/lead", "tab:web"]);
  // A lead that is stopped has no state, but its domain is still there.
  const stopped = overview({});
  noteResults({ ...stopped, domains: [{ ...stopped.domains[0]!, lead: undefined }] }, undefined);
  assert.deepEqual([...stored.keys()].sort(), ["read", "read:web/lead", "tab:web"]);
});
