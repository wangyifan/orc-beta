import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { runNew } from "../src/new.ts";
import { runPersona } from "../src/persona.ts";
import { sessionFiles } from "../src/state.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(() => {
  f = new Fixture();
});

afterEach(() => f.dispose());

function write(file: string, text: string): void {
  const path = join(f.home, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const headings = (text: string) => text.split("\n").filter((line) => line.startsWith("# "));

test("composes base, domain, overlay and memory index in this order", async () => {
  f.domains.web?.checks.push("make test");
  write("personas/web.md", "---\ngoal: Ship it.\n---\n- Use port 1.\n");
  write("memory/global/MEMORY.md", "- [g](g.md): a global fact\n");
  write("memory/web/MEMORY.md", "- [w](w.md): a web fact\n");
  write("memory/data/MEMORY.md", "- [d](d.md): a data fact\n");
  const lead = await f.run(runPersona, "show", "web");
  assert.deepEqual(headings(lead), ["# Role: lead", "# Domain: web", "# Memory"]);
  const expected = [
    "# Domain: web",
    "Goal: Ship it.",
    `Repos (main checkouts):\n- app: ${f.repo}`,
    "Checks before each commit, in the worktree:\n- `make test`",
    "Workers at the same time: at most 2",
    "- Use port 1.",
    "# Memory",
    `Directory: ${join(f.home, "memory")}`,
    "## global/MEMORY.md",
    "- [g](g.md): a global fact",
    "## web/MEMORY.md",
    "- [w](w.md): a web fact",
  ];
  assert.equal(lead.slice(lead.indexOf("# Domain: web")), expected.join("\n\n"));

  const worker = await f.run(runPersona, "show", "web", "--worker");
  assert.deepEqual(headings(worker), ["# Role: worker", "# Domain: web", "# Memory"]);
  assert.doesNotMatch(worker, /Workers at the same time/);
});

test("only the lead of orc-config gets the text about the config, before its domain and the notes of the user", async () => {
  f.addDomain("orc-config", { orc: f.repo });
  write("personas/orc-config.md", "---\ngoal: Write the config.\n---\n- My own note.\n");
  const special = "# Your work: the config and the personas of orc";
  const lead = await f.run(runPersona, "show", "orc-config");
  assert.deepEqual(headings(lead), ["# Role: lead", special, "# Domain: orc-config", "# Memory"]);
  assert.match(lead, /\n\n- My own note\.\n\n# Memory/);
  for (const args of [["orc-config", "--worker"], ["web"], ["web", "--worker"]]) {
    assert.ok(!(await f.run(runPersona, "show", ...args)).includes(special), args.join(" "));
  }
});

test("needs no overlay and no memory", async () => {
  const text = await f.run(runPersona, "show", "web");
  assert.match(text, /# Domain: web\n\nRepos/);
  assert.match(text, /worktree: none\n/);
  assert.match(text, /## global\/MEMORY.md\n\n\(empty\)\n\n## web\/MEMORY.md\n\n\(empty\)$/);
});

test("rejects a broken overlay and bad arguments", async () => {
  const broken = ["Use port 1.", "---\n---\nx\n", "---\ngoal: a\nchecks: [b]\n---\nx\n", "---\ngoal: [\n---\n", "---\ngoal: a\n"];
  for (const text of broken) {
    write("personas/web.md", text);
    await assert.rejects(f.run(runPersona, "show", "web"), /web\.md: must start with "---", "goal: <text>"/);
  }
  await assert.rejects(f.run(runPersona, "web"), /expected show <domain>/);
  await assert.rejects(f.run(runPersona, "show", "nope"), /unknown domain "nope"/);
});

test("orc new gives the worker its persona and writes nothing into the worktree", async () => {
  await f.run(runNew, "web", "t");
  const persona = readFileSync(sessionFiles(f.home, "web", "t").persona, "utf8");
  assert.equal(persona.trimEnd(), await f.run(runPersona, "show", "web", "--worker"));
  assert.equal(f.git(f.worktree("t"), "status", "--short"), "");
});
