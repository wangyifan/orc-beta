import assert from "node:assert/strict";
import { test } from "node:test";
import { follow, Rings } from "../src/browser/rings.ts";
import type { DialogView, Overview, SessionView } from "../src/web/api.ts";

type State = Partial<SessionView>;

let clock = 0;
/** A state of a session. Each one has a new time, as after a hook. */
const at = (status: SessionView["status"], more: State = {}): State => ({ status, changed: `t${++clock}`, ...more });
const asks = () => at("waiting", { reason: "permission" });
const failed = () => at("waiting", { reason: "error" });
const working = at("working");
/** A question that only the screen shows, so there is no time of a hook. */
const asked = (topic: string, more: State = {}): State => ({ status: "waiting", reason: "input", dialog: { id: topic, topic, text: "", cut: false, options: [] } satisfies DialogView, ...more });

const view = (name: string, state: State): SessionView => ({
  ...{ id: `web/${name}`, name, role: name === "lead" ? "lead" : "worker", status: "exited", user: false, held: 0 },
  ...state,
});

function overview(lead: State | undefined, workers: Record<string, State> = {}): Overview {
  const domain = { name: "web", maxWorkers: 2, mail: 0 };
  const views = Object.entries(workers).map(([name, state]) => view(name, state));
  return { daemon: true, proposals: 0, domains: [{ ...domain, lead: lead && view("lead", lead), workers: views }] };
}

/** Returns what the page plays for each overview after the first one. */
function play([first, ...others]: Overview[]): (string | undefined)[] {
  const rings = new Rings();
  assert.equal(rings.next(first!), undefined);
  return others.map((next) => rings.next(next));
}

test("a session that begins to need the user asks for an answer", () => {
  for (const reason of ["permission", "input"] as const) {
    const state = at("waiting", { reason });
    assert.deepEqual(play([overview(working), overview(state)]), ["question"]);
    assert.deepEqual(play([overview(working, { t: working }), overview(working, { t: state })]), ["question"]);
  }
});

test("a dialog before the first hook asks for an answer, and the next dialog too", () => {
  const starting = at("starting");
  const dialog = asked;
  const states = [starting, dialog("trust"), starting, dialog("trust"), dialog("server")];
  assert.deepEqual(play(states.map((t) => overview(working, { t }))), ["question", undefined, undefined, "question"]);
});

test("a question that only the screen shows rings once, and the status from before does not ring again", () => {
  const done = at("done");
  const states = [done, asked("account"), { ...asked("account"), message: "another width" }, done, asked("account"), done];
  assert.deepEqual(play(states.map((lead) => overview(lead))), ["question", undefined, undefined, undefined, undefined]);
});

test("the same question from the screen and from a hook rings once, but two hooks ring twice", () => {
  const { dialog } = asked("bash");
  const hook = () => at("waiting", { reason: "permission", dialog });
  assert.deepEqual(play([working, asked("bash"), hook()].map((t) => overview(working, { t }))), ["question", undefined]);
  // A tool of a subagent writes "working" while the dialog is open.
  assert.deepEqual(play([working, hook(), asked("bash")].map((t) => overview(working, { t }))), ["question", undefined]);
  assert.deepEqual(play([working, hook(), hook()].map((t) => overview(working, { t }))), ["question", "question"]);
});

test("a question that comes again after some seconds rings again", () => {
  const rings = new Rings();
  const next = (state: State, now: number) => rings.next(overview(state), now);
  const done = at("done");
  assert.deepEqual([next(done, 0), next(asked("a"), 1_000), next(done, 60_000), next(asked("a"), 61_000)], [undefined, "question", undefined, undefined]);
  assert.deepEqual([next(done, 70_000), next(asked("a"), 73_000)], [undefined, "question"]);
});

test("the end of a turn rings softly for a lead, and not for a worker", () => {
  assert.deepEqual(play([overview(working), overview(at("done"))]), ["done"]);
  assert.deepEqual(play([overview(working, { t: working }), overview(working, { t: at("done") })]), [undefined]);
});

test("an error rings for a lead, and not for a worker", () => {
  assert.deepEqual(play([overview(working), overview(failed())]), ["question"]);
  assert.deepEqual(play([overview(working, { t: working }), overview(working, { t: failed() })]), [undefined]);
});

test("nothing else rings", () => {
  const states = [undefined, at("starting"), at("waiting", { reason: "idle" }), at("working"), at("waiting", { reason: "idle" }), at("exited"), undefined];
  assert.deepEqual(play(states.map((lead) => overview(lead))), Array(6).fill(undefined));
});

test("the first overview does not ring, also after a pause", () => {
  const rings = new Rings();
  const old = overview(at("done"), { t: asks() });
  assert.deepEqual([rings.next(old), rings.next(old)], [undefined, undefined]);
  rings.forget();
  assert.equal(rings.next(overview(at("done"), { t: asks() })), undefined);
  assert.equal(rings.next(overview(asks())), "question");
});

test("a change while the connection was away rings once", () => {
  // The whole turn was between the two overviews.
  const after = overview(at("done"));
  assert.deepEqual(play([overview(at("done")), after, after]), ["done", undefined]);
  // A worker that did not exist before.
  assert.deepEqual(play([overview(working), overview(working, { t: asks() })]), ["question"]);
});

test("the same event does not ring twice", () => {
  const [done, question] = [at("done"), asks()];
  const other = { ...done, message: "another text" };
  assert.deepEqual(play([working, done, other, { ...done, status: "exited" as const }, done].map((lead) => overview(lead))), ["done", undefined, undefined, undefined]);
  assert.deepEqual(play([working, question, { ...question, message: "x" }].map((t) => overview(working, { t }))), ["question", undefined]);
});

test("the next event of the same session rings again", () => {
  assert.deepEqual(play([working, at("done"), at("working"), at("done")].map((lead) => overview(lead))), ["done", undefined, "done"]);
  assert.deepEqual(play([working, asks(), at("working"), asks(), asks()].map((lead) => overview(lead))), ["question", undefined, "question", "question"]);
});

test("two events at the same time give one ring, and the question wins", () => {
  assert.deepEqual(play([overview(working, { a: working, b: working }), overview(at("done"), { a: asks(), b: asks() })]), ["question"]);
  const [web, ai] = [overview(asks()), overview(at("done"))];
  const both = (one: Overview, two: Overview): Overview => ({ ...one, domains: [...one.domains, { ...two.domains[0]!, name: "ai", lead: { ...two.domains[0]!.lead!, id: "ai/lead" } }] });
  assert.deepEqual(play([both(overview(working), overview(working)), both(web, ai)]), ["question"]);
});

test("a question stops a done sound, and a done sound waits for a question", () => {
  assert.deepEqual([follow(undefined, "question"), follow(undefined, "done")], ["play", "play"]);
  assert.equal(follow("done", "question"), "play");
  assert.equal(follow("question", "done"), "wait");
  assert.deepEqual([follow("question", "question"), follow("done", "done")], ["skip", "skip"]);
});
