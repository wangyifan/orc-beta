import { OrcError } from "./errors.ts";
import { runProcess } from "./process.ts";

/** Runs git in a repo and returns stdout. Throws if git fails. */
export async function git(repo: string, args: string[]): Promise<string> {
  return (await gitOutput(repo, args)).trim();
}

/** The same as `git`, but it keeps the spaces and empty lines at both ends. */
export async function gitOutput(repo: string, args: string[]): Promise<string> {
  const { code, stdout, stderr } = await runProcess("git", ["-C", repo, ...args]);
  if (code !== 0) throw new OrcError(`git ${args[0]} failed in ${repo}: ${stderr.trim()}`);
  return stdout;
}

/**
 * Returns the refs of the default branch: the local branch first, then its origin copy.
 * New branches start from the first one. It does not fetch, so it is as fresh as the main checkout.
 */
export async function defaultBranchRefs(repo: string): Promise<[string, ...string[]]> {
  // for-each-ref reports a missing ref as empty output, so a real git error still throws.
  const originHead = await git(repo, ["for-each-ref", "--format=%(symref:lstrip=3)", "refs/remotes/origin/HEAD"]);
  const names = originHead ? [originHead] : ["main", "master"];
  const refs = [...names.map((name) => `refs/heads/${name}`), ...names.map((name) => `refs/remotes/origin/${name}`)];
  const existing = (await git(repo, ["for-each-ref", "--format=%(refname)", ...refs])).split("\n");
  const [first, ...others] = refs.filter((ref) => existing.includes(ref)).map(shortRef);
  if (!first) throw new OrcError(`cannot find the default branch of ${repo} (tried ${names.join(", ")})`);
  return [first, ...others];
}

/** Returns undefined for a git repo. */
export async function findRepoProblem(path: string): Promise<string | undefined> {
  const { code, stderr } = await runProcess("git", ["-C", path, "rev-parse", "--git-dir"]);
  return code === 0 ? undefined : `is not a git repo (${stderr.trim().split("\n")[0]})`;
}

export async function branchExists(repo: string, branch: string): Promise<boolean> {
  return (await git(repo, ["for-each-ref", `refs/heads/${branch}`])) !== "";
}

/** True if git ignores the path, so that nobody can commit it by mistake. */
export async function isIgnored(directory: string, path: string): Promise<boolean> {
  const { code, stderr } = await runProcess("git", ["-C", directory, "check-ignore", "-q", "--", path]);
  if (code > 1) throw new OrcError(`git check-ignore failed in ${directory}: ${stderr.trim()}`);
  return code === 0;
}

/** Counts the commits of a branch that no default branch ref has. */
export async function countUnmerged(repo: string, branch: string): Promise<number> {
  const merged = (await defaultBranchRefs(repo)).map((ref) => `^${ref}`);
  return Number(await git(repo, ["rev-list", "--count", branch, ...merged]));
}

/** Says why the removal of a worktree would lose work, or returns undefined. */
export async function unsavedWork(worktree: string): Promise<string | undefined> {
  if ((await git(worktree, ["status", "--porcelain"])) !== "") return "uncommitted changes";
  const branches = await git(worktree, ["for-each-ref", "--count=1", "--contains", "HEAD", "refs/heads", "refs/remotes"]);
  return branches === "" ? "commits that are on no branch" : undefined;
}

export async function isWorktree(repo: string, path: string): Promise<boolean> {
  const list = await git(repo, ["worktree", "list", "--porcelain"]);
  return list.split("\n").includes(`worktree ${path}`);
}

function shortRef(ref: string): string {
  return ref.replace(/^refs\/(heads|remotes)\//, "");
}
