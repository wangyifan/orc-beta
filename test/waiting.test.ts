import assert from "node:assert/strict";
import { test } from "node:test";
import { waitingTool } from "../src/browser/waiting.ts";
import type { ChatRow } from "../src/web/api.ts";

const tool = (id: number, name: string, summary: string, result?: string): ChatRow => ({ id, kind: "tool", name, summary, input: "", result });
const prompt = (id: number): ChatRow => ({ id, kind: "prompt", from: "orc", text: "Do it" });
const ask = (text: string) => ({ text });

test("the tool call without a result waits", () => {
  const rows = [prompt(0), tool(1, "Read", "a.ts", "ok"), tool(2, "Bash", "npm test")];
  assert.equal(waitingTool(rows, ask("Bash command\n\nnpm test\n\nDo you want to proceed?"))?.id, 2);
  // orc cannot read each dialog.
  assert.equal(waitingTool(rows, undefined)?.id, 2);
});

test("with several calls at the same time, the text of the question decides", () => {
  const rows = [prompt(0), tool(1, "Bash", "npm run build --workspace web"), tool(2, "Bash", "npm run build"), tool(3, "Edit", "src/lib.ts")];
  assert.equal(waitingTool(rows, ask("Bash command\n\nnpm run build --work\nspace web"))?.id, 1);
  assert.equal(waitingTool(rows, ask("Bash command\n\nnpm run build"))?.id, 2);
  assert.equal(waitingTool([...rows, tool(4, "Bash", "node -e …")], ask("node -e 'a very long command'"))?.id, 4);
});

test("the question of a subagent belongs to the last open call", () => {
  assert.equal(waitingTool([prompt(0), tool(1, "Agent", "Look at the logs")], ask("Bash command\n\nls"))?.id, 1);
});

test("a call from before the last prompt does not wait", () => {
  assert.equal(waitingTool([tool(0, "Bash", "npm test"), prompt(1)], ask("npm test")), undefined);
  assert.equal(waitingTool([prompt(0), tool(1, "Bash", "ls", "")], undefined), undefined);
});
