import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { runLead } from "../src/lead.ts";
import { readMessages } from "../src/mailbox.ts";
import { runPersona } from "../src/persona.ts";
import { runCompact, runProposals, runPropose } from "../src/proposals.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(() => {
  f = new Fixture();
  f.addDomain("data", { app: f.repo });
});

afterEach(() => f.dispose());

const memory = (file: string) => join(f.home, "memory", file);

function fact(name: string, description: string, text = "The fact."): string {
  const path = join(f.root, "fact.md");
  writeFileSync(path, `---\nname: ${name}\ndescription: ${description}\nupdated: 2026-12-28\n---\n${text}\n`);
  return path;
}

function asAgent(session: string): void {
  f.callerDomain = "web";
  f.env.ORC_SESSION = session;
}

function asUser(): void {
  f.callerDomain = undefined;
}

test("an approved proposal is in the index of every lead", async () => {
  asAgent("lead");
  assert.match(await f.run(runPropose, fact("use-utc", "Read before you write a time.")), /^added proposal web-use-utc/);
  asUser();
  assert.match(await f.run(runProposals, "ls"), /^web-use-utc {2}Read before you write a time\.$/m);
  assert.match(await f.run(runProposals, "approve", "web-use-utc"), /as global\/use-utc\.md/);
  for (const domain of ["web", "data"]) {
    const persona = await f.run(runPersona, "show", domain);
    assert.match(persona, /## global\/MEMORY\.md\n\n- \[use-utc\]\(use-utc\.md\): Read before you write a time\.\n/);
  }
  assert.match(readFileSync(memory("global/use-utc.md"), "utf8"), /The fact\./);
  assert.equal(await f.run(runProposals, "ls"), "no proposals");
});

test("a second approval with the same name replaces the fact and keeps the other lines", async () => {
  for (const [name, text] of [["a", "one"], ["b", "one"], ["a", "two"]] as const) {
    await f.run(runPropose, fact(name, text, text));
    await f.run(runProposals, "approve", `user-${name}`);
  }
  assert.equal(readFileSync(memory("global/MEMORY.md"), "utf8"), "- [b](b.md): one\n- [a](a.md): two\n");
  assert.match(readFileSync(memory("global/a.md"), "utf8"), /two\n$/);
});

test("reject deletes the proposal", async () => {
  await f.run(runPropose, fact("a", "x"));
  assert.match(await f.run(runPropose, fact("a", "y")), /^replaced proposal user-a/);
  assert.equal(await f.run(runProposals, "reject", "user-a"), "rejected user-a");
  assert.ok(!existsSync(memory("global")));
  await assert.rejects(f.run(runProposals, "approve", "user-a"), /no proposal "user-a"/);
  await assert.rejects(f.run(runProposals, "approve", "../web/x"), /no proposal/);
});

test("agents cannot review, and workers cannot propose", async () => {
  await f.run(runPropose, fact("a", "x"));
  asAgent("lead");
  await assert.rejects(f.run(runProposals, "approve", "user-a"), /only the user can approve/);
  await assert.rejects(f.run(runProposals, "reject", "user-a"), /only the user can reject/);
  asAgent("t");
  await assert.rejects(f.run(runPropose, fact("b", "x")), /only a lead can propose/);
});

test("rejects a file that is not a fact, with all problems", async () => {
  const path = join(f.root, "x.md");
  writeFileSync(path, "---\nname: ../x\nupdated: today\n---\n");
  await assert.rejects(f.run(runPropose, path), /"name" must match.*"description" must be.*"updated" must be.*is missing/s);
  await assert.rejects(f.run(runPropose, join(f.root, "none.md")), /cannot read the fact/);
});

test("compact asks each lead that exists", async () => {
  await assert.rejects(f.run(runCompact), /no lead runs/);
  await f.run(runLead, "start", "web");
  assert.match(await f.run(runCompact), /^asked web\/lead to compact its memory\nwarning: the daemon/);
  assert.equal(readMessages(f.home, "web", "lead")[0]?.subject, "compact your memory");
  assert.equal(readMessages(f.home, "data", "lead").length, 0);
});
