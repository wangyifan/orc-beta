import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { sessionPermissions } from "../src/settings.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(() => {
  f = new Fixture();
  f.addDomain("data", { app: f.repo, etl: "/srv/etl" });
  f.addDomain("orc-config", { orc: "/srv/orc" });
});

afterEach(() => f.dispose());

const LIVE = ["config.yaml", "domains/**", "personas/**", "config.git/**"];
const rights = (domain: string, role: "lead" | "worker") => sessionPermissions(f.config, f.domains[domain]!, role === "lead" ? "lead" : "t", role);
// f.home starts with "/", so each path starts with "//", which means absolute.
const rule = (tool: string, path: string) => `${tool}(/${f.home}/${path})`;

test("no lead and no worker of any domain can edit the live config", () => {
  for (const domain of ["web", "data", "orc-config"]) {
    for (const role of ["lead", "worker"] as const) {
      const { allow, deny } = rights(domain, role);
      for (const path of LIVE) assert.ok(deny.includes(rule("Edit", path)), `${domain} ${role} ${path}`);
      const editable = allow.filter((text) => text.startsWith("Edit"));
      const expected = [...(role === "lead" ? [rule("Edit", `memory/${domain}/**`)] : []), ...(domain === "orc-config" && role === "lead" ? [rule("Edit", "orc-config/draft/**")] : [])];
      assert.deepEqual(editable, expected);
    }
  }
});

test("only the lead of orc-config reads the config, the repos and the memory of all domains", () => {
  const all = [...LIVE.map((path) => rule("Read", path)), rule("Read", "memory/**"), `Read(/${f.repo}/**)`, "Read(//srv/etl/**)", "Read(//srv/orc/**)"];
  const { allow } = rights("orc-config", "lead");
  for (const text of all) assert.ok(allow.includes(text), text);
  assert.ok(!rights("web", "lead").allow.includes("Read(//srv/etl/**)"));
  for (const text of [...LIVE.map((path) => rule("Read", path)), rule("Read", "memory/**")]) {
    assert.ok(!rights("web", "lead").allow.includes(text));
    assert.ok(!rights("orc-config", "worker").allow.includes(text));
  }
  // The memory of the other domains stays closed for writes.
  assert.ok(rights("orc-config", "lead").deny.includes(rule("Edit", "memory/web/**")));
});
