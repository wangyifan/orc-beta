import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runNew } from "../src/new.ts";
import { Fixture } from "./fixture.ts";

/** Everything that a new worker leaves behind. <root>, <time> and <id> stand for what differs in each fixture. */
function result(f: Fixture) {
  const clean = (text: string) =>
    text.replaceAll(f.root, "<root>").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>").replace(/"write": "[^"]+"/, '"write": "<id>"');
  const files = readdirSync(f.root, { recursive: true, encoding: "utf8" })
    .filter((path) => statSync(join(f.root, path)).isFile())
    // The objects and the index are binary, and the logs have times. The answers of git below cover them.
    .filter((path) => !/\.git\/(objects\/|.*\bindex$|(.*\/)?logs\/)/.test(path))
    .sort()
    .map((path) => [path, statSync(join(f.root, path)).mode, clean(readFileSync(join(f.root, path), "utf8"))]);
  const questions = ["status --porcelain --branch", "fsck", "log --all --format=%s|%D", "reflog --all --format=%gD|%gs", "worktree list"];
  // Sorted, because git sorts the entries of a reflog by their second.
  const ask = (path: string, question: string) => clean(f.git(path, ...question.split(" "))).split("\n").sort();
  const git = [f.repo, f.worktree("t")].flatMap((path) => questions.map((question) => ask(path, question)));
  return { files, git, sessions: f.sessions, calls: clean(JSON.stringify(f.calls)) };
}

test("a worker of the fixture is the same as one of orc new", async () => {
  const real = new Fixture();
  const copy = new Fixture();
  try {
    await real.run(runNew, "web", "t");
    await copy.startWorker();
    assert.deepEqual(result(copy), result(real));
  } finally {
    real.dispose();
    copy.dispose();
  }
});
