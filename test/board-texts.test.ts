import assert from "node:assert/strict";
import { test } from "node:test";
import { boardsOf, countPosts, dayText, timeText } from "../src/browser/board-texts.ts";
import type { DomainView, SessionView } from "../src/web/api.ts";

const boards = [{ name: "new", posts: 27, workers: 3 }, { name: "old", posts: 5, workers: 0 }];
const domain = (some?: typeof boards) => ({ name: "web", maxWorkers: 1, mail: 0, workers: [], boards: some }) as DomainView;
const session = (role: "lead" | "worker", board?: string) => ({ id: "web/t", name: "t", role, status: "done", user: false, held: 0, board }) as SessionView;
const number = (...args: Parameters<typeof boardsOf>) => countPosts(boardsOf(...args));

test("a worker has the tab only with a board, and a lead with the posts of all boards", () => {
  assert.equal(number(session("worker", "new"), domain(boards)), 27);
  assert.equal(number(session("worker"), domain(boards)), undefined);
  assert.equal(number(session("lead"), domain(boards)), 32);
  assert.equal(number(session("lead"), domain()), undefined);
  assert.equal(number(session("worker", "new"), domain([{ name: "new", posts: 0, workers: 1 }])), 0, "an empty board has a tab");
});

test("a post has its time, and the days have names", () => {
  assert.equal(timeText(new Date(2026, 11, 31, 0, 5).toISOString()), "00:05");
  const now = new Date(2026, 11, 31, 12);
  assert.equal(dayText(new Date(2026, 11, 31, 0, 1).toISOString(), now), "Today");
  assert.equal(dayText(new Date(2026, 11, 30, 23, 59).toISOString(), now), "Wed, Dec 30");
  assert.equal(dayText(new Date(2026, 11, 30).toISOString(), new Date(2027, 0, 1)), "Wed, Dec 30, 2026");
});
