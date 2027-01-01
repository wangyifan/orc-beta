import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { buildLine } from "../src/browser/build-line.ts";
import { Builds, compareBuilds } from "../src/web/build.ts";

const root = mkdtempSync(join(tmpdir(), "orc-test-build-"));
after(() => rmSync(root, { recursive: true }));

const LINE = '<meta name="build" content="" />';
const write = (name: string, text: string) => writeFileSync(join(root, name), text);
/** The time when the files are no longer new. */
const later = () => Date.now() + 60_000;

/** What a page has that loads now. */
function hashIn(builds: Builds): string {
  return /content="([^"]*)"/.exec(builds.mark(LINE))![1]!;
}

/** A server that starts now, with a page and a server of one file each. */
function start(): Builds {
  return new Builds(() => new Map([["page//app/main.js", join(root, "main.js")], ["server//cli.js", join(root, "cli.js")], ["page//gone.js", join(root, "gone.js")]]));
}

test("the page fits to the server, or one of the two is older", () => {
  const [old, now] = [{ page: "p1", server: "s1" }, { page: "p2", server: "s2" }];
  assert.equal(compareBuilds("p1", old, old), "same");
  // After a build and before the restart: the open page still fits, and a page that loads now does not.
  assert.equal(compareBuilds("p1", old, now), "same");
  assert.equal(compareBuilds("p2", old, now), "old server");
  // After the restart.
  assert.equal(compareBuilds("p2", now, now), "same");
  assert.equal(compareBuilds("p1", now, now), "old page");
});

test("a change of only one side needs no restart or no reload", () => {
  const before = { page: "p1", server: "s1" };
  const page = { page: "p2", server: "s1" };
  assert.deepEqual(["p1", "p2"].map((own) => compareBuilds(own, before, page)), ["old page", "same"]);
  const server = { page: "p1", server: "s2" };
  assert.deepEqual([before, server].map((started) => compareBuilds("p1", started, server)), ["same", "same"]);
});

test("a page or a server that knows no hash gives a line only if the other one answers", () => {
  // An older server has sent the page, and then the new one has started.
  assert.equal(compareBuilds("", { page: "p", server: "s" }, { page: "p", server: "s" }), "same");
  assert.equal(buildLine(false, "same"), undefined);
  // The older server still runs, and says nothing.
  assert.equal(buildLine(false, undefined)?.command, "make restart-web");
  // Somebody went back to an older orc.
  assert.equal(buildLine(true, undefined)?.canReload, true);
});

test("only an old page has the button, and only an old server the command", () => {
  const [page, server] = [buildLine(true, "old page"), buildLine(true, "old server")];
  assert.deepEqual([page?.canReload, page?.command], [true, undefined]);
  assert.match(page!.text, /text that you have not sent/);
  assert.deepEqual([server?.canReload, server?.command], [undefined, "make restart-web"]);
  assert.equal(buildLine(true, "same"), undefined);
});

test("the same content has the same hash after another build, and a new content has another one", () => {
  write("main.js", "one");
  write("cli.js", "one");
  const server = start();
  const own = hashIn(server);
  assert.match(own, /^[0-9a-f]{16}$/);
  // A build writes the files again.
  write("main.js", "one");
  assert.deepEqual([server.compare(own, later()), hashIn(start())], ["same", own]);
  // The same length, so only the time and the content differ.
  write("main.js", "two");
  write("cli.js", "two");
  const fresh = hashIn(server);
  assert.notEqual(fresh, own);
  assert.deepEqual([server.compare(own, later()), server.compare(fresh, later())], ["same", "old server"]);
  const restarted = start();
  assert.deepEqual([restarted.compare(own, later()), restarted.compare(fresh, later())], ["old page", "same"]);
});

test("there is no answer while a build writes the files", () => {
  write("main.js", "one");
  const server = start();
  const own = hashIn(server);
  write("main.js", "");
  assert.equal(server.compare(own, Date.now() + 1_000), undefined);
  write("main.js", "one");
  assert.equal(server.compare(own, later()), "same");
  // The clock of the computer went back.
  assert.equal(server.compare(own, Date.now() - 60_000), "same");
});

test("the page has the line for the hash, and the files of orc give one", () => {
  const html = readFileSync(join(import.meta.dirname, "../web/index.html"), "utf8");
  assert.equal(html.split(LINE).length, 2);
  assert.match(new Builds().mark(html), /<meta name="build" content="[0-9a-f]{16}" \/>/);
});
