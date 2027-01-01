import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { main } from "../src/main.ts";
import { orcVersion } from "../src/version.ts";

const PROJECT = join(import.meta.dirname, "..");
/** The only part of .github/ that the public repo needs. */
const FORM = ".github/ISSUE_TEMPLATE/x.yml";
let root: string;
let repo: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "orc archive-")));
  repo = join(root, "a clone");
  env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  Object.assign(env, { HOME: root, XDG_CONFIG_HOME: root });
  run(root, "git", "init", "-q", "-b", "main", repo);
  for (const file of [".gitattributes", "scripts/archive.sh"]) cpSync(join(PROJECT, file), join(repo, file));
  for (const file of [".claude/decisions.md", ".github/workflows/x.yml", ".github/x.yml", FORM, "docs/.claude/kept.md", "CLAUDE.md"]) write(file, "x\n");
  commit("feat: x");
});

afterEach(() => rmSync(root, { recursive: true }));

function write(file: string, text: string): void {
  mkdirSync(join(repo, file, ".."), { recursive: true });
  writeFileSync(join(repo, file), text);
}

function run(cwd: string, program: string, ...args: string[]): string {
  return execFileSync(program, args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
}

const git = (...args: string[]) => run(repo, "git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args);
const archive = (...args: string[]) => run(repo, "scripts/archive.sh", ...args);
const list = (file: string) => run(root, "tar", "-tzf", file).split("\n").filter((name) => !name.endsWith("/"));

function commit(message: string): void {
  git("add", ".");
  git("commit", "-qm", message);
}

test("the archive has one directory with the version, and nothing private", () => {
  const file = archive("0.2.0");
  assert.equal(file, join(repo, "orc-0.2.0.tgz"));
  const names = [".gitattributes", FORM, "CLAUDE.md", "VERSION", "docs/.claude/kept.md", "scripts/archive.sh"];
  assert.deepEqual(list(file).sort(), names.map((name) => `orc-0.2.0/${name}`).sort());
  assert.equal(run(root, "tar", "-xzOf", file, "orc-0.2.0/VERSION"), "v0.2.0");
  // The source archives of GitHub come from `git archive` without options.
  git("archive", "-o", join(root, "plain.tar"), "HEAD");
  const plain = run(root, "tar", "-tf", join(root, "plain.tar")).split("\n").filter((name) => /^\.(claude|github).*[^/]$/.test(name));
  assert.deepEqual(plain, [FORM]);
});

test("the same commit and version give the same bytes, whatever the user has", () => {
  const [one, two] = [join(root, "one"), join(root, "two")];
  for (const directory of [one, two]) mkdirSync(directory);
  const first = archive("0.2.0", "HEAD", one);
  writeFileSync(join(root, ".gitconfig"), "[tar]\n\tumask = 0077\n[core]\n\tautocrlf = true\n");
  write("CLAUDE.md", "not committed\n");
  write("new.txt", "new\n");
  chmodSync(join(repo, "CLAUDE.md"), 0o600);
  assert.deepEqual(readFileSync(first), readFileSync(archive("0.2.0", "HEAD", two)));
  commit("fix: y");
  assert.deepEqual(readFileSync(first), readFileSync(archive("0.2.0", "HEAD~1", two)));
  assert.notDeepEqual(readFileSync(first), readFileSync(archive("0.2.0", "HEAD", two)));
});

test("a wrong version or commit makes no archive", () => {
  for (const args of [[], ["v0.2.0"], ["0.2"], ["../0.2.0"], ["0.2.0", "none"], ["0.2.0", "HEAD", "/nonexistent"]]) {
    const { status } = spawnSync("scripts/archive.sh", args, { cwd: repo, env });
    assert.notEqual(status, 0, args.join(" "));
  }
  assert.equal(git("status", "--porcelain"), "");
});

test("orc --version is the release in the archive, and git describe in a clone", async () => {
  const hash = git("rev-parse", "--short", "HEAD");
  assert.equal(await orcVersion(repo), hash);
  git("tag", "v0.2.0");
  git("tag", "other");
  assert.equal(await orcVersion(repo), "v0.2.0");
  commitChange();
  assert.match(await orcVersion(repo), /^v0\.2\.0-1-g[0-9a-f]+$/);
  // In a git hook.
  assert.match(await orcVersion(repo, { ...process.env, GIT_DIR: "/nonexistent" }), /^v0\.2\.0-1-g/);
  write("CLAUDE.md", "changed\n");
  assert.match(await orcVersion(repo), /^v0\.2\.0-1-g[0-9a-f]+-dirty$/);

  // The archive keeps its version in a git repo of the user.
  const file = archive("0.3.0", "HEAD", root);
  run(repo, "tar", "-xzf", file);
  assert.equal(await orcVersion(join(repo, "orc-0.3.0")), "v0.3.0");
});

test("without git and without a version, orc --version says so", async () => {
  assert.match(await orcVersion(root), /^unknown version/);
  assert.match(await orcVersion(repo, { PATH: "/nonexistent" }), /^unknown version/);
  assert.match(await orcVersion(join(repo, "docs")), /^unknown version/, "a copy below another repo");
});

test("orc --version needs no config, and package.json claims no version", async () => {
  const out: string[] = [];
  const io = { env: { ORC_HOME: "/nonexistent" }, out: (line: string) => out.push(line), err: assert.fail };
  assert.equal(await main(["--version"], io), 0);
  assert.equal(out.length, 1);
  for (const file of ["package.json", "package-lock.json"]) assert.equal(JSON.parse(readFileSync(join(PROJECT, file), "utf8")).version, undefined);
});

function commitChange(): void {
  write("CLAUDE.md", "y\n");
  commit("docs: y");
}
