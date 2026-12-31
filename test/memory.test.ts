import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { memoryRules } from "../src/memory.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(() => {
  f = new Fixture();
  f.addDomain("data", { app: f.repo });
});

afterEach(() => f.dispose());

// f.home starts with "/", so each path starts with "//", which means absolute.
const path = (scope: string) => `/${f.home}/memory/${scope}/**`;

test("a lead writes only its own domain", () => {
  const { allow, deny } = memoryRules(f.config, "web", "lead");
  const writable = allow.filter((rule) => rule.startsWith("Edit"));
  assert.deepEqual(writable, [`Edit(${path("web")})`]);
  assert.deepEqual(deny, [`Edit(${path("global")})`, `Edit(${path("proposals")})`, `Edit(${path("data")})`]);
  assert.ok(allow.includes(`Read(${path("global")})`));
});

test("a worker reads global and its domain, and writes nothing", () => {
  assert.deepEqual(memoryRules(f.config, "web", "worker"), {
    allow: [`Read(${path("global")})`, `Read(${path("web")})`],
    deny: [`Edit(/${f.home}/memory/**)`],
  });
});
