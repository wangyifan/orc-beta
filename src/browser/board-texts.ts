import type { BoardSummaryView, DomainView, SessionView } from "../web/api.ts";

/** The boards that the page of a session shows: the one of a worker, or all of the domain for a lead. */
export function boardsOf({ role, board }: SessionView, { boards = [] }: DomainView): BoardSummaryView[] {
  if (role === "lead") return boards;
  return boards.filter(({ name }) => name === board);
}

/** The number next to the name of the tab, or undefined if there is no tab. */
export function countPosts(boards: BoardSummaryView[]): number | undefined {
  return boards.length === 0 ? undefined : boards.reduce((total, { posts }) => total + posts, 0);
}

export function timeText(time: string): string {
  return new Date(time).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** Posts stand below their day. The year is only there if it is another one. */
export function dayText(time: string, now: Date): string {
  const date = new Date(time);
  if (date.toDateString() === now.toDateString()) return "Today";
  const year = date.getFullYear() === now.getFullYear() ? {} : ({ year: "numeric" } as const);
  return date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", ...year });
}
