import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { DOUBLE_CLICK_MS, Folds } from "../src/browser/folds.ts";

let folds: Folds;
let redraws: number;

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  redraws = 0;
  folds = new Folds(() => redraws++);
  folds.open({ domain: "orca", session: "orca/lead" });
});

const wait = (ms: number) => mock.timers.tick(ms);
const open = () => ["orca", "web", "bi"].filter((domain) => folds.isOpen(domain));

/** Clicks on a lead. As in the browser, the page changes after the click. */
function click(domain: string, canFold = true): boolean {
  const isSecond = folds.click(domain, canFold ? domain : undefined);
  if (!isSecond) folds.open({ domain, session: `${domain}/lead` });
  return isSecond;
}

test("without a choice, only the lead on the page is open", () => {
  assert.deepEqual(open(), ["orca"]);
  folds.open({ domain: "web" });
  assert.deepEqual(open(), ["web"]);
  folds.open({ domain: "" });
  assert.deepEqual(open(), []);
});

test("after a click, the rows stay until no second click can follow", () => {
  assert.equal(click("web"), false);
  wait(DOUBLE_CLICK_MS - 1);
  // The status comes once a second, also between two clicks.
  folds.open({ domain: "web", session: "web/lead" });
  assert.deepEqual([open(), folds.session, redraws], [["orca"], "orca/lead", 0]);
  wait(1);
  assert.deepEqual([open(), folds.session, redraws], [["web"], "web/lead", 1]);
});

test("a double click toggles the state from before the first click, at once", () => {
  click("web");
  assert.equal(click("web"), true);
  assert.deepEqual([open(), redraws], [["web"], 1]);
  wait(DOUBLE_CLICK_MS * 2);
  assert.equal(redraws, 1, "the timer of the first click has stopped");
  click("web");
  click("web");
  assert.deepEqual(open(), []);
});

test("a double click folds a lead that the user opened before, also if another lead is on the page", () => {
  folds.toggle("web");
  assert.deepEqual(open(), ["orca", "web"]);
  click("web");
  click("web");
  assert.deepEqual(open(), []);
});

test("the choice stays when the user goes to another lead and comes back", () => {
  folds.toggle("orca");
  folds.toggle("web");
  for (const domain of ["bi", "web", "orca"]) {
    click(domain);
    wait(DOUBLE_CLICK_MS);
    assert.deepEqual(open(), domain === "bi" ? ["web", "bi"] : ["web"]);
  }
});

test("two clicks on different rows, or with a longer time between them, are no double click", () => {
  assert.deepEqual([click("web"), click("bi"), click("web")], [false, false, false]);
  wait(DOUBLE_CLICK_MS);
  assert.equal(click("web"), false);
  wait(DOUBLE_CLICK_MS);
  assert.deepEqual(open(), ["web"]);
});

test("the rows do not move while the button of the mouse is down for the second click", () => {
  click("web");
  wait(DOUBLE_CLICK_MS - 1);
  folds.press();
  wait(DOUBLE_CLICK_MS - 1);
  assert.equal(click("web"), true);
  assert.deepEqual(open(), ["web"]);
});

test("the rows do not draw again between a press and its click", () => {
  folds.press();
  assert.equal(folds.isPressed, true);
  click("web");
  assert.deepEqual([folds.isPressed, redraws], [false, 0], "the page and the highlight change at once");
  folds.press();
  click("web");
  assert.deepEqual([folds.isPressed, open(), redraws], [false, ["web"], 1]);
});

test("a press without a click, for example a drag, does not stop the list for long", () => {
  folds.press();
  folds.open({ domain: "web" });
  wait(DOUBLE_CLICK_MS);
  assert.deepEqual([folds.isPressed, open(), redraws], [false, ["web"], 1]);
});

test("a drag of a lead ends the press at once, and does not count as a click", () => {
  click("web");
  folds.press();
  folds.drag();
  assert.deepEqual([folds.isPressed, open(), redraws], [false, ["web"], 1]);
  assert.equal(click("web"), false);
});

test("a double click on a row with nothing to fold makes no choice", () => {
  assert.deepEqual([click("orca", false), click("orca", false)], [false, true]);
  assert.deepEqual(open(), ["orca"]);
  click("bi", false);
  click("bi", false);
  folds.open({ domain: "web" });
  assert.deepEqual(open(), ["web"]);
});

test("the button toggles what the user sees, each time", () => {
  folds.toggle("orca");
  assert.deepEqual(open(), []);
  folds.toggle("orca");
  assert.deepEqual(open(), ["orca"]);
  // Between a click on the lead and the redraw.
  click("web");
  folds.toggle("web");
  assert.deepEqual([open(), redraws], [["orca", "web"], 3]);
  assert.equal(click("web"), false, "a click before the button does not count");
});
