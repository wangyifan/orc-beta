import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { runApprove } from "../src/approve.ts";
import { runNew } from "../src/new.ts";
import { readState, sessionFiles, type SessionState, updateActivity } from "../src/state.ts";
import { FakeField } from "./fake-field.ts";
import { Fixture } from "./fixture.ts";

const screen = (name: string) => readFileSync(join(import.meta.dirname, "screens", `${name}.txt`), "utf8");
const IDLE = `${"─".repeat(40)}\n❯\u00a0\n${"─".repeat(40)}\n`;

interface Tools {
  approve: (...args: string[]) => Promise<string>;
  /** Shows a plan with a text field that works. */
  openPlan: () => FakeField;
  state: () => SessionState;
}

/** Each test has its own home, because they run at the same time: some of them wait for 3 s or more. */
function example(name: string, run: (tools: Tools) => Promise<void>): void {
  test(name, async () => {
    const f = new Fixture();
    try {
      await f.run(runNew, "web", "t");
      const { state: file } = sessionFiles(f.home, "web", "t");
      const openPlan = () => {
        const field = new FakeField(IDLE);
        f.tui = field;
        updateActivity(file, { status: "working" });
        updateActivity(file, { status: "waiting", reason: "permission", message: "Approve the plan" });
        return field;
      };
      await run({ approve: (...args) => f.run(runApprove, "t", ...args), openPlan, state: () => readState(file) });
    } finally {
      f.dispose();
    }
  });
}

describe("an answer in a text field", { concurrency: true }, () => {
  example("writes an answer into the text field, with new lines and all first letters, and sends it", async ({ approve, openPlan, state }) => {
    for (const text of ["Add a step.\n\n1. 中文\n2. more", "/help", "!ls", "#a", "-", "?", "y".repeat(2_000), "line\n".repeat(90) + "end"]) {
      const field = openPlan();
      assert.equal(await approve("3", "--", text), "answered web/t");
      assert.deepEqual([field.sent, state().status], [[`3: ${text}`], "working"]);
    }
  });

  example("deletes an old text in the field before each answer", async ({ approve, openPlan, state }) => {
    for (const cursor of [0, 2]) {
      for (const [args, sent] of [[["1"], "1: "], [["3", "new"], "3: new"]] as const) {
        const field = openPlan();
        [field.text, field.cursor] = ["old\n\ntext", cursor];
        await approve(...args);
        assert.deepEqual(field.sent, [sent]);
      }
    }
  });

  example("in an empty field, a number is a letter, so orc leaves the field first", async ({ approve, openPlan, state }) => {
    const field = openPlan();
    field.cursor = 2;
    await approve("2");
    assert.deepEqual(field.sent, ["2: "]);
  });

  example("sends nothing if the field does not take the text, and leaves no part of it", async ({ approve, openPlan, state }) => {
    const field = openPlan();
    field.change = (text) => text.slice(0, 5);
    await assert.rejects(approve("3", "a long text"), /web\/t did not take the text, so orc did not send it$/);
    assert.deepEqual([field.sent, field.text], [[], ""]);
    assert.equal(state().reason, "permission");
  });

  example("deletes the text again if Enter does not send it", async ({ approve, openPlan }) => {
    const field = openPlan();
    field.takesEnter = false;
    await assert.rejects(approve("3", "text"), /web\/t did not send the text$/);
    assert.deepEqual([field.sent, field.text], [[], ""]);
  });

  example("says so if a text can still be in the field", async ({ approve, openPlan }) => {
    const field = openPlan();
    field.takesEnter = false;
    field.onEnter = () => (field.isDead = true);
    await assert.rejects(approve("3", "text"), /did not send the text\. The text can still be in the field/);
  });

  example("presses no Enter if another dialog opens while orc writes", async ({ approve, openPlan, state }) => {
    const field = openPlan();
    field.change = () => {
      field.other = screen("bash");
      return "";
    };
    await assert.rejects(approve("3", "text"), /did not take the text, so orc did not send it/);
    assert.deepEqual(field.sent, []);
    assert.ok(!field.keys.includes("Enter"));
  });

  example("two answers at the same time do not mix", async ({ approve, openPlan, state }) => {
    const field = openPlan();
    const results = await Promise.allSettled([approve("3", "one"), approve("3", "two")]);
    assert.deepEqual(results.map(({ status }) => status).sort(), ["fulfilled", "rejected"]);
    assert.equal(field.sent.length, 1);
  });
});
