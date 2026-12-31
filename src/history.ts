import { existsSync } from "node:fs";
import { join } from "node:path";
import { readLiveFiles } from "./draft.ts";
import { OrcError } from "./errors.ts";
import { runProcess } from "./process.ts";

/** A hook or a signature of the user can wait for an answer that nobody gives. */
const TIMEOUT_MS = 10_000;

/**
 * The history of the live config files. It is a git directory apart from its work tree. A `.git` in the home of orc would
 * make it the project of all leads for Claude Code, which would then load one `.claude/settings.local.json` for all of them.
 */
export function historyDirectory(home: string): string {
  return join(home, "config.git");
}

/** Commits the live files as they are. Does nothing if the last commit has them already. */
export async function recordConfig(home: string, message: string): Promise<void> {
  if (!existsSync(historyDirectory(home))) await run(home, ["init", "-q"]);
  const known = (await run(home, ["ls-files", "-z", "--", "config.yaml", "domains", "personas"])).split("\0").filter(Boolean);
  const files = [...new Set([...readLiveFiles(home).keys(), ...known])];
  // "-f", because the user can have a global .gitignore. The names are explicit, so nothing else gets in.
  await run(home, ["add", "-A", "-f", "--", ...files]);
  if ((await run(home, ["status", "--porcelain", "--untracked-files=no", "--", ...files])) === "") return;
  await run(home, ["commit", "-q", "-m", message, "--", ...files]);
}

async function run(home: string, args: string[]): Promise<string> {
  const place = ["-C", home, "--git-dir", historyDirectory(home), "--work-tree", home, "--literal-pathspecs"];
  const { code, stdout, stderr } = await runProcess("git", [...place, ...args], { timeoutMs: TIMEOUT_MS });
  if (code !== 0) throw new OrcError(`git ${args[0]} failed: ${stderr.trim().split("\n")[0]}`);
  return stdout;
}
