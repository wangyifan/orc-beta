import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProcessResult } from "../src/process.ts";
import { Tmux, type TmuxOptions, withoutClaudeSession } from "../src/tmux.ts";

function fake(result: Partial<ProcessResult>) {
  const calls: { args: string[]; options: TmuxOptions }[] = [];
  const tmux = new Tmux(async (args, options) => {
    calls.push({ args, options });
    return { code: 0, stdout: "", stderr: "", ...result };
  });
  return { tmux, calls };
}

test("run uses the socket of the domain and passes stdin", async () => {
  const { tmux, calls } = fake({ stdout: "ok\n" });
  assert.equal(await tmux.run("web", ["load-buffer", "-"], { input: "text" }), "ok\n");
  assert.deepEqual(calls, [{ args: ["-L", "orc-web", "load-buffer", "-"], options: { input: "text" } }]);
});

test("captureRows returns the length of the history, and the rows of the history and the screen", async () => {
  const { tmux, calls } = fake({ stdout: "2\nline 1\n\nscreen\n\n" });
  assert.deepEqual(await tmux.captureRows("web", "lead", 100), { size: 2, rows: ["line 1", "", "screen", ""] });
  // One call of tmux, so that no output comes between the two.
  assert.deepEqual(calls.map(({ args }) => args.slice(2).join(" ")), ["display-message -p -t =lead: #{history_size} ; capture-pane -e -p -S -100 -t =lead:"]);
});

test("run reports the tmux error", async () => {
  const { tmux } = fake({ code: 1, stderr: "can't find session: x\n" });
  await assert.rejects(tmux.run("web", ["kill-session", "-t", "x"]), {
    message: "tmux kill-session failed (exit 1): can't find session: x",
  });
});

test("listSessions returns the session names", async () => {
  const { tmux } = fake({ stdout: "lead\nfix-auth\n" });
  assert.deepEqual(await tmux.listSessions("web"), ["lead", "fix-auth"]);
});

test("listSessions returns nothing if the server does not run", async () => {
  for (const stderr of [
    "no server running on /tmp/tmux-1000/orc-web\n",
    "error connecting to /tmp/tmux-1000/orc-web (No such file or directory)\n",
  ]) {
    assert.deepEqual(await fake({ code: 1, stderr }).tmux.listSessions("web"), []);
  }
});

test("listSessions does not hide other errors", async () => {
  const { tmux } = fake({ code: 1, stderr: "error connecting to /tmp/x (Permission denied)\n" });
  await assert.rejects(tmux.listSessions("web"), /Permission denied/);
});

test("withoutClaudeSession removes the variables of the calling session only", () => {
  const user = { PATH: "/bin", CLAUDE_CONFIG_DIR: "/c", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_OAUTH_TOKEN: "t" };
  const session = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "s", CLAUDE_CODE_MESSAGING_TOKEN: "m", AI_AGENT: "a" };
  assert.deepEqual(withoutClaudeSession({ ...user, ...session }), user);
  const outside = { ...user, CLAUDE_CODE_MAX_OUTPUT_TOKENS: "9" };
  assert.deepEqual(withoutClaudeSession(outside), outside);
});
