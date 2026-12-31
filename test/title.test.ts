import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { isAmbiguous, labelOf } from "../src/browser/status.ts";
import { runNew } from "../src/new.ts";
import { runLs } from "../src/sessions.ts";
import { readState, sessionFiles } from "../src/state.ts";
import { cleanTitle, readTitle } from "../src/title.ts";
import type { SessionView } from "../src/web/api.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(async () => {
  f = new Fixture();
  await f.run(runNew, "web", "t");
});

afterEach(() => f.dispose());

const title = () => readTitle(f.env, readState(sessionFiles(f.home, "web", "t").state));
const renamed = (customTitle: string) => ({ type: "custom-title", customTitle, sessionId: "s" });
const PROMPT = { type: "user", message: { content: "q" } };
const line = (record: unknown) => `${JSON.stringify(record)}\n`;

test("the last /rename wins", () => {
  assert.equal(title(), undefined);
  const file = f.writeTranscript("t", "a", [PROMPT, renamed("one"), PROMPT, renamed("two"), PROMPT]);
  assert.equal(title(), "two");
  appendFileSync(file, line(renamed("three")) + line(PROMPT));
  assert.equal(title(), "three");
});

test("the titles that Claude Code makes by itself do not count", () => {
  const own = [{ type: "ai-title", aiTitle: "x" }, { type: "agent-name", agentName: "x" }, renamed("Fix the login (Branch)"), renamed("Fix it (Branch 2)")];
  const file = f.writeTranscript("t", "a", [PROMPT, ...own]);
  assert.equal(title(), undefined);
  appendFileSync(file, line(renamed("mine")) + own.map(line).join(""));
  assert.equal(title(), "mine");
});

test("a text about a name record is not a name", () => {
  const text = JSON.stringify(renamed("x"));
  f.writeTranscript("t", "a", [{ type: "user", message: { content: text } }, { type: "assistant", message: { content: [{ type: "tool_use", input: renamed("x") }] } }]);
  assert.equal(title(), undefined);
  f.writeTranscript("t", "b", [{ type: "custom-title" }, { type: "custom-title", customTitle: 5 }, renamed(" \u0007 ")], -5);
  assert.equal(title(), undefined);
});

test("a new transcript without a name keeps the name of the older one", () => {
  f.writeTranscript("t", "a", [renamed("one")]);
  f.writeTranscript("t", "b", [PROMPT], -5);
  assert.equal(title(), "one");
  f.writeTranscript("t", "b", [PROMPT, renamed("two")], -5);
  assert.equal(title(), "two");
});

test("an older worker with the same id leaves no name behind", () => {
  f.writeTranscript("t", "a", [renamed("one")], 60);
  assert.equal(title(), undefined);
});

test("reads only the new bytes, and a line only when it is complete", () => {
  const file = f.writeTranscript("t", "a", [PROMPT, renamed("one")]);
  assert.equal(title(), "one");
  // A second read of the start would not find the name any more.
  writeFileSync(file, readFileSync(file, "utf8").replace("custom-title", "custom-xxxxx"));
  const next = line(renamed("修复"));
  // The cut is in the middle of a character.
  const bytes = Buffer.from(next);
  const cut = bytes.indexOf("修") + 1;
  appendFileSync(file, bytes.subarray(0, cut));
  assert.equal(title(), "one");
  appendFileSync(file, bytes.subarray(cut));
  assert.equal(title(), "修复");
  writeFileSync(file, line(PROMPT));
  assert.equal(title(), undefined);
});

test("a name is one short line without hidden characters", () => {
  assert.equal(cleanTitle("  Fix\tthe \r\n login  "), "Fix the login");
  assert.equal(cleanTitle("\x1b[31mred\x1b[0m \u202Eabc\u200B\u0007"), "[31mred[0m abc");
  assert.equal(cleanTitle("修复 登录 🚀"), "修复 登录 🚀");
  assert.equal(cleanTitle("<b>x</b>"), "<b>x</b>");
  assert.equal(cleanTitle("🚀".repeat(60)), "🚀".repeat(60));
  assert.equal(cleanTitle("🚀".repeat(61)), `${"🚀".repeat(59)}…`);
});

test("ls shows the name in the last column, in quotes, so that it cannot look like another session", async () => {
  const before = await f.run(runLs);
  assert.doesNotMatch(before, /NAME/);
  await f.run(runNew, "web", "u");
  f.writeTranscript("t", "a", [renamed('web/u"  app\norc/web/u  done [user]')]);
  assert.deepEqual((await f.run(runLs)).split("\n"), [
    "SESSION  REPO  BRANCH     STATUS    AGE  NAME",
    `web/t    app   orc/web/t  starting  0m   "web/u' app orc/web/u done [user]"`,
    "web/u    app   orc/web/u  starting  0m   -",
  ]);
});

test("a lead has no name of its own", () => {
  const directory = join(f.home, "web");
  f.writeTranscriptOf(directory, "a", [renamed("one")]);
  const now = new Date().toISOString();
  assert.equal(readTitle(f.env, { role: "lead", domain: "web", directory, created: now, changed: now, status: "done" }), undefined);
});

test("the page needs the id if a name fits two workers", () => {
  const view = (name: string, title?: string): SessionView => ({ id: `web/${name}`, name, title, status: "done", user: false, held: 0 });
  const [a, b, c, d] = [view("a", "Login"), view("b", "login"), view("c", "Ａ"), view("d", "web/b")] as const;
  const workers = [a, b, c, d, view("e", "Other"), view("f")];
  assert.deepEqual(workers.map(labelOf), ["Login", "login", "Ａ", "web/b", "Other", "f"]);
  assert.deepEqual(workers.map((worker) => isAmbiguous(worker, workers)), [true, true, true, true, false, false]);
  assert.equal(isAmbiguous(view("a"), [view("a"), view("g", "A")]), true);
});
