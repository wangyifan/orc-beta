import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type RateLimits, recordAccount, recordUsage } from "./usage.ts";

/**
 * orc statusline <directory> <checkout>, which Claude Code runs with its data on stdin.
 * It records the limits, and then prints what the status line of the user prints. It never throws, and Claude Code shows
 * no error of it. `askLater` starts a process that asks for the account of a period.
 */
export async function runStatusLine(
  [directory = "", checkout = directory]: string[],
  readInput: () => string,
  env: NodeJS.ProcessEnv,
  print: (text: string) => void,
  askLater: (period: string) => void,
): Promise<void> {
  let input = "";
  try {
    input = readInput();
    const { rate_limits: limits } = JSON.parse(input) as { rate_limits?: RateLimits };
    const period = env.ORC_HOME ? await recordUsage(env.ORC_HOME, limits) : undefined;
    if (period !== undefined) askLater(period);
  } catch (error) {
    await logError(env, error);
  }
  const command = userCommand(directory, checkout, env);
  if (command === undefined) return;
  // The same shell, directory and environment as from Claude Code, which also shows no output of a command that fails.
  const { status, stdout } = spawnSync("/bin/sh", ["-c", command], { input, env, stdio: ["pipe", "pipe", "inherit"] });
  if (status === 0) print(stdout.toString());
}

/** Asks for the account of a period, in a process of its own: Claude Code can stop the status line at any time. */
export async function runAccount(period: string, env: NodeJS.ProcessEnv): Promise<void> {
  try {
    const { askAccount } = await import("./account.ts");
    const account = await askAccount(env);
    if (account === undefined) throw new Error('"claude auth status" names no claude.ai account, so the page does not show the usage');
    await recordAccount(env.ORC_HOME ?? "", period, account.key);
  } catch (error) {
    await logError(env, error);
  }
}

/**
 * The setting of orc hides the status line of the user, so orc finds it in the files. It reads them each time, because
 * the user can change them. Claude Code merges the other fields, such as `padding`, by itself.
 */
function userCommand(directory: string, checkout: string, env: NodeJS.ProcessEnv): string | undefined {
  const files = [
    // In a worktree, Claude Code uses the local file of the main checkout. It still reads one in the worktree.
    join(checkout, ".claude/settings.local.json"),
    join(directory, ".claude/settings.local.json"),
    join(directory, ".claude/settings.json"),
    join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json"),
  ];
  for (const file of files) {
    const command = commandIn(file);
    if (command !== undefined) return command;
  }
  return undefined;
}

function commandIn(file: string): string | undefined {
  try {
    const command: unknown = JSON.parse(readFileSync(file, "utf8")).statusLine?.command;
    return typeof command === "string" && command !== "" ? command : undefined;
  } catch {
    // Most projects do not have the file. Claude Code itself tells the user about a wrong one.
    return undefined;
  }
}

async function logError(env: NodeJS.ProcessEnv, error: unknown): Promise<void> {
  // Loaded only here, because this runs after each answer of each session.
  const { logHookError } = await import("./hook.ts");
  // Not the text of a JSON error: it has a part of the input.
  const text = error instanceof SyntaxError ? "the input is not JSON" : (error as Error).message;
  if (env.ORC_HOME) logHookError(env.ORC_HOME, `statusline ${env.ORC_DOMAIN}/${env.ORC_SESSION}: ${text}`);
}
