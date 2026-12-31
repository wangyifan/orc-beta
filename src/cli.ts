#!/usr/bin/env node
import { openSync, readFileSync, writeFileSync } from "node:fs";

const [command, event] = process.argv.slice(2);

// Claude Code runs a hook on every tool call. This path loads neither the config nor the commands.
if (command === "hook" && event !== undefined && !event.startsWith("-")) {
  const { hookLog, needsAttention, runHook } = await import("./hook.ts");
  const state = runHook(event, () => readFileSync(0, "utf8"), process.env, (text) => {
    // Unlike console.log, this throws if Claude Code does not listen any more. Posts of a board then come again later.
    writeFileSync(1, `${text}\n`);
  });
  if (state && needsAttention(state)) {
    // A process of its own, so that a slow network does not hold up Claude Code.
    const { spawn } = await import("node:child_process");
    const { ORC_HOME = "", ORC_DOMAIN, ORC_SESSION } = process.env;
    const args = [process.argv[1] ?? "", "notify", `${ORC_DOMAIN}/${ORC_SESSION}`, "--changed", state.changed];
    const log = openSync(hookLog(ORC_HOME), "a");
    spawn(process.execPath, args, { detached: true, stdio: ["ignore", "ignore", log] }).unref();
  }
} else if (command === "statusline") {
  // After each answer, so it is as fast as a hook.
  const { runAccount, runStatusLine } = await import("./statusline.ts");
  const args = process.argv.slice(3);
  if (args[0] === "--account") await runAccount(args[1] ?? "", process.env);
  else {
    const { spawn } = await import("node:child_process");
    await runStatusLine(args, () => readFileSync(0, "utf8"), process.env, (text) => process.stdout.write(text), (period) => {
      // A process of its own, because Claude Code can stop this one at any time.
      spawn(process.execPath, [process.argv[1] ?? "", "statusline", "--account", period], { detached: true, stdio: "ignore" }).unref();
    });
  }
} else {
  const { main } = await import("./main.ts");
  process.exitCode = await main(process.argv.slice(2), {
    env: process.env,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
}
