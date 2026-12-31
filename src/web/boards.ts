import { statSync } from "node:fs";
import { boardFile, type Post, readPosts, withBoard } from "../board.ts";
import { boardNames } from "../board-command.ts";
import type { SessionState } from "../state.ts";
import type { BoardSummaryView } from "./api.ts";

/** The number of posts and the last one, by file. The loop of the page asks each second, and an old board never changes. */
const known = new Map<string, { version: string; count: number; last: Post | undefined }>();

/** Returns the boards of a domain, the one with the newest post first. An empty one without workers is of a failed `orc new`. */
export function listBoards(home: string, domain: string, states: Map<string, SessionState>): BoardSummaryView[] {
  const boards = boardNames(home, domain, states).map((name) => {
    const { count, last } = summarize(boardFile(home, domain, name));
    return { name, posts: count, workers: withBoard(states, name).length, last: last?.time };
  });
  return boards.filter(({ posts, workers }) => posts > 0 || workers > 0).sort((a, b) => (b.last ?? "").localeCompare(a.last ?? ""));
}

function summarize(file: string): { count: number; last: Post | undefined } {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return { count: 0, last: undefined };
  const version = `${stat.ino} ${stat.size} ${stat.mtimeMs}`;
  const old = known.get(file);
  if (old?.version === version) return old;
  const { posts } = readPosts(file);
  const summary = { version, count: posts.length, last: posts.at(-1) };
  known.set(file, summary);
  return summary;
}
