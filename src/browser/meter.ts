import { h } from "./dom.ts";

/** From here on, the text next to a bar is as strong as a title. Claude Code usually compacts a conversation before that. */
export const NEARLY_FULL = 90;

/** Green, yellow or red. It is also the class of the bar. */
export type Level = "low" | "high" | "full";

/** The first percentages that are yellow and red. */
export interface Limits {
  high: number;
  full: number;
}

/** Takes the rounded number, so that the color agrees with the number next to the bar. */
export function levelOf(percent: number, { high, full }: Limits): Level {
  if (percent >= full) return "full";
  return percent >= high ? "high" : "low";
}

/** A bar that shows how much is used. Without a number, it is empty. */
export function meter(percent = 0, level?: Level): HTMLElement {
  const fill = h("span");
  fill.style.width = `${percent}%`;
  return h("span", { class: level === undefined ? "meter" : `meter ${level}` }, fill);
}
