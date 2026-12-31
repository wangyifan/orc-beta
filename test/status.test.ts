import assert from "node:assert/strict";
import { test } from "node:test";
import { controlTexts, domainLabel, domainLabelWithId, fullStatus, isTaken, isWorking, labelOfName, lineOf, nextWaiting, statusText, tasksText, visibleWorkers, waitingSessions } from "../src/browser/status.ts";
import type { DomainView, SessionView } from "../src/web/api.ts";

const session = (name: string, more: Partial<SessionView> = {}): SessionView => ({
  ...{ id: `web/${name}`, name, role: "worker", status: "working", user: false, held: 0 },
  ...more,
});
const lead = session("lead", { role: "lead" });

test("the capsules say who has the control and how many messages wait", () => {
  const texts = (user: boolean, held: number) => controlTexts(session("t", { user, held }), { lead });
  assert.deepEqual(texts(true, 0), ["you control this worker"]);
  assert.deepEqual(texts(true, 1), ["you control this worker", "1 message of the lead waits"]);
  assert.deepEqual(texts(true, 12), ["you control this worker", "12 messages of the lead wait"]);
  // These wait for the end of the turn, not for the user.
  assert.deepEqual(texts(false, 3), []);
});

test("a domain with a display name shows it, and a question before a stop also has the id", () => {
  const [plain, named] = [{ name: "web" }, { name: "ai", displayName: "Shop AI" }];
  assert.deepEqual([domainLabel(plain), domainLabel(named)], ["web", "Shop AI"]);
  assert.deepEqual([domainLabelWithId(plain), domainLabelWithId(named)], ["web", "Shop AI (ai)"]);
  assert.deepEqual(["web", "ai", "user"].map((name) => labelOfName(name, [plain, named])), ["web", "Shop AI", "user"]);
});

test("without a lead, nobody waits for the release", () => {
  const worker = session("t", { user: true, held: 2 });
  assert.deepEqual([isTaken(worker, { lead }), isTaken(worker, {})], [true, false]);
  assert.deepEqual(controlTexts(worker, {}), []);
});

test("a lead that is closed still shows the workers that need the user or that the user controls", () => {
  const workers = [
    session("works"),
    session("taken", { user: true }),
    session("asks", { status: "waiting", reason: "permission" }),
    session("failed", { status: "waiting", reason: "error" }),
  ];
  const names = (isOpen: boolean, domain: { lead?: SessionView }) => visibleWorkers({ ...domain, workers }, isOpen).map(({ name }) => name);
  assert.deepEqual(names(false, { lead }), ["taken", "asks"]);
  assert.deepEqual(names(false, {}), ["asks"]);
  assert.deepEqual(names(true, { lead }), ["works", "taken", "asks", "failed"]);
  const onPage = visibleWorkers({ lead, workers }, false, "web/failed").map(({ name }) => name);
  assert.deepEqual(onPage, ["taken", "asks", "failed"], "also the worker on the page");
});

const waits = (reason: SessionView["reason"], minute?: number): Partial<SessionView> => ({
  ...{ status: "waiting", reason },
  ...(minute !== undefined && { changed: `2026-12-28T10:0${minute}:00.000Z` }),
});
const domain = (name: string, lead: SessionView | undefined, workers: SessionView[] = []): DomainView => ({ ...{ name, maxWorkers: 2, mail: 0 }, lead, workers });

test("the sessions that wait: the oldest first, with a lead that an error stopped, and without a worker with an error", () => {
  const domains = [
    domain("web", session("lead", { role: "lead", ...waits("error", 3) }), [
      session("screen", waits("input")),
      session("young", waits("permission", 5)),
      session("failed", waits("error", 1)),
      session("old", waits("input", 2)),
    ]),
    domain("bi", session("lead", { id: "bi/lead", role: "lead", ...waits("idle", 1) })),
    domain("ai", undefined),
  ];
  assert.deepEqual(waitingSessions(domains).map(({ name }) => name), ["old", "lead", "young", "screen"]);
});

test("the button goes through the sessions that wait, from the one on the page or the one that it opened last", () => {
  const waiting = ["a", "b", "c"].map((name) => session(name));
  const next = (...places: (string | undefined)[]) => nextWaiting(waiting, places)?.name;
  assert.deepEqual([next(undefined, undefined), next("web/x", undefined)], ["a", "a"]);
  assert.deepEqual([next("web/a"), next("web/b"), next("web/c")], ["b", "c", "a"]);
  assert.equal(next(undefined, "web/a"), "b", "the user went back to the list");
  assert.equal(next("web/b", "web/a"), "c", "the page wins");
  assert.equal(next("web/x", "web/answered"), "a");
  assert.equal(nextWaiting(waiting.slice(0, 1), ["web/a"])?.name, "a");
  assert.equal(nextWaiting([], [undefined]), undefined);
});

test("the second line says what a session asks or answered, without a done: at the start", () => {
  const line = (more: Partial<SessionView>) => lineOf(session("t", more));
  assert.equal(line({ ...waits("permission"), message: "Bash: ls" }), "Bash: ls");
  assert.deepEqual([line(waits("permission")), line(waits("input"))], ["needs your approval", "asks a question"]);
  assert.equal(line({ ...waits("error"), message: "API Error: 529" }), "stopped by an error");
  const texts = ["done: ok", "Done:ok", "**done:** ok", "done：ok", "ok", "It is done: ok", "done:"];
  assert.deepEqual(texts.map((message) => line({ status: "done", message })), ["ok", "ok", "ok", "ok", "ok", "It is done: ok", "done"]);
  assert.equal(line({ ...waits("idle"), result: { time: "", message: "done: ok" } }), "ok", "after a restart");
  assert.equal(line(waits("idle")), "idle");
  assert.equal(line({ status: "working", tool: "Bash", result: { time: "", message: "old" } }), "working, Bash");
});

test("the tooltip has the full status in words", () => {
  assert.deepEqual(fullStatus(session("t", { ...waits("input"), message: "Which one?" }), false), ["asks a question", "Which one?"]);
  assert.deepEqual(fullStatus(session("t", { status: "done", message: "done: ok" }), true), ["done, not read yet", "ok"]);
  assert.deepEqual(fullStatus(session("t", { ...waits("error"), message: "API Error: 529" }), false), ["stopped by an error", "API Error: 529"]);
  assert.deepEqual(fullStatus(session("t"), false), ["working"]);
});

test("a turn runs only while Claude starts or works, and a background task is not enough", () => {
  const runs = (more: Partial<SessionView>) => isWorking(session("t", more));
  assert.deepEqual([runs({ status: "working", tool: "Bash" }), runs({ status: "starting" })], [true, true]);
  assert.deepEqual((["done", "queued", "exited"] as const).map((status) => runs({ status, backgroundTasks: 1 })), [false, false, false]);
  assert.deepEqual((["permission", "input", "error", "idle"] as const).map((reason) => runs(waits(reason))), [false, false, false, false]);
});

test("background tasks stand before the message, and in the tooltip and the header after the status", () => {
  const done = (backgroundTasks: number, message?: string) => session("t", { status: "done", backgroundTasks, message });
  assert.deepEqual([tasksText(done(1)), tasksText(done(3)), tasksText(session("t"))], ["1 background task", "3 background tasks", undefined]);
  assert.deepEqual([lineOf(done(1, "done: ok")), lineOf(done(1))], ["ok", ""], "the number needs no word next to it");
  assert.deepEqual([statusText(done(2)), statusText(session("t", { ...waits("idle"), backgroundTasks: 1 }))], ["done, 2 background tasks", "idle, 1 background task"]);
  assert.deepEqual(fullStatus(done(1, "done: ok"), true), ["done, 1 background task, not read yet", "ok"]);
});
