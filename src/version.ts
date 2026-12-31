import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { OrcError } from "./errors.ts";
import { runProcess } from "./process.ts";

/** The version of the release from the archive, or what `git describe` gives in a clone. It never fails. */
export async function orcVersion(root = join(import.meta.dirname, ".."), env = process.env): Promise<string> {
  try {
    // Only scripts/archive.sh makes this file. It comes first, because the archive can be in a git repo of the user.
    return readFileSync(join(root, "VERSION"), "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return (await describe(root, env)) ?? "unknown version (no file VERSION, and not a git clone)";
}

async function describe(root: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  // In a git hook, these variables name another repo.
  const own = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("GIT_")));
  const git = async (...args: string[]) => {
    const { code, stdout } = await runProcess("git", ["-C", root, ...args], { env: own });
    return code === 0 ? stdout.trim() : undefined;
  };
  try {
    // A copy without VERSION below another repo must not show the version of that repo.
    if ((await git("rev-parse", "--show-toplevel")) !== realpathSync(root)) return undefined;
    return await git("describe", "--tags", "--match", "v[0-9]*", "--always", "--dirty");
  } catch (error) {
    if (error instanceof OrcError) return undefined; // git is not installed
    throw error;
  }
}
