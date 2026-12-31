import type { UsageView, UsedWindowView } from "../web/api.ts";
import { h, List } from "./dom.ts";
import { type Level, levelOf, meter, NEARLY_FULL } from "./meter.ts";

/** The rows of the bar, from top to bottom. */
const LIMITS = [
  { window: "five_hour", label: "5h", name: "5-hour usage" },
  { window: "seven_day", label: "1w", name: "Weekly usage" },
] as const;

/** The names from Claude Code that a user knows in another form. */
const PLANS = new Map([
  ["free", "Free"],
  ["pro", "Pro"],
  ["max", "Max"],
  ["max_5x", "Max 5x"],
  ["max_20x", "Max 20x"],
  ["ultra", "Ultra"],
  ["team", "Team"],
  ["enterprise", "Enterprise"],
]);

const LEVELS = { high: 80, full: NEARLY_FULL };

const DAY_MS = 24 * 60 * 60 * 1000;
const TIME = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
const FULL_TIME = { weekday: "long", year: "numeric", month: "long", day: "numeric", ...TIME } as const;

export interface AccountTexts {
  email: string;
  /** Absent if Claude Code does not name the plan. */
  plan?: string | undefined;
  /** The column can cut a long email. */
  tooltip: string;
}

export interface LimitTexts {
  /** For example "5h". */
  label: string;
  /** 0 to 100. Absent if orc does not know the number. */
  percent?: number | undefined;
  /** Absent without a number. */
  level?: Level | undefined;
  /** "42%", or a dash. */
  number: string;
  /** "resets 17:30" within the next 24 hours, then "resets Fri". Empty without a number. */
  resets: string;
  tooltip: string;
  /** For screen readers. */
  spoken: string;
}

export function accountTexts({ email, plan: id }: UsageView): AccountTexts {
  const plan = id === undefined ? undefined : (PLANS.get(id) ?? id);
  return { email, plan, tooltip: `Claude account: ${[email, plan].filter((text) => text !== undefined).join(" · ")}` };
}

/** All times are in the time zone of the browser. */
export function limitTexts({ windows }: UsageView, now: Date): LimitTexts[] {
  return LIMITS.map(({ window, label, name }) => {
    const used = windows[window];
    return used ? knownLimit(used, label, name, now) : unknownLimit(label, name);
  });
}

function knownLimit({ used, resets, time }: UsedWindowView, label: string, name: string, now: Date): LimitTexts {
  const percent = Math.round(used);
  const reset = new Date(resets * 1000);
  const isSoon = reset.getTime() - now.getTime() < DAY_MS;
  const clock = reset.toLocaleTimeString("en-US", TIME);
  const day = (weekday: "short" | "long") => reset.toLocaleDateString("en-US", { weekday });
  return {
    label,
    percent,
    level: levelOf(percent, LEVELS),
    number: `${percent}%`,
    resets: `resets ${isSoon ? clock : day("short")}`,
    tooltip: `${name} of Claude: ${percent}%\nResets on ${fullTime(reset)}\norc got this number on ${fullTime(new Date(time))}`,
    spoken: `${name} ${percent}%, resets ${isSoon ? `at ${clock}` : `on ${day("long")}`}`,
  };
}

function unknownLimit(label: string, name: string): LimitTexts {
  const tooltip = `${name} of Claude: no number yet\nNobody has reported one since the last reset or the last change of the account.\nThe next answer of Claude in a session of orc brings it.`;
  return { label, number: "–", resets: "", tooltip, spoken: `${name}: no number yet` };
}

function fullTime(date: Date): string {
  return date.toLocaleString("en-US", FULL_TIME);
}

/** Is there if the last page of this browser had the bar. It has no email, because it stays after the login ends. */
const KEY = "usage-bar";
/** Keeps the place of the bar. The page does not show it. */
const UNKNOWN: UsageView = { email: "\u00a0", windows: {} };

/**
 * The present Claude account and one row for each limit. Without a claude.ai account, it is empty. A row that does not
 * change keeps its element, because a new one would close the tooltip.
 */
export class UsageBar {
  readonly element = h("div", { class: "usage", role: "group", "aria-label": "Claude account and usage" });
  private readonly rows = new List<AccountTexts | LimitTexts>(
    this.element,
    (row) => ("email" in row ? "account" : row.label),
    (row) => ("email" in row ? accountRow(row) : limitRow(row)),
  );
  private view: UsageView | null = localStorage.getItem(KEY) === null ? null : UNKNOWN;

  constructor() {
    this.refresh();
  }

  update(view: UsageView | null): void {
    this.view = view;
    if (view) localStorage.setItem(KEY, "yes");
    else localStorage.removeItem(KEY);
    this.refresh();
  }

  /** The texts also change with the time: the day of a reset becomes its hour. */
  refresh(): void {
    const { view } = this;
    this.element.classList.toggle("unknown", view === UNKNOWN);
    this.rows.update(view ? [accountTexts(view), ...limitTexts(view, new Date())] : []);
  }
}

function accountRow({ email, plan, tooltip }: AccountTexts): HTMLElement {
  return h("p", { class: "account", title: tooltip }, h("span", { class: "email" }, email), plan !== undefined && h("span", { class: "plan" }, ` · ${plan}`));
}

/** One image with a label: a screen reader reads it when the user gets there, and says nothing when the number changes. */
function limitRow({ label, percent, level, number, resets, tooltip, spoken }: LimitTexts): HTMLElement {
  return h(
    "div",
    { class: percent !== undefined && percent >= NEARLY_FULL ? "limit strong" : "limit", role: "img", "aria-label": spoken, title: tooltip },
    h("span", { class: "label" }, label),
    meter(percent, level),
    h("span", { class: "number" }, number),
    h("span", { class: "resets" }, resets),
  );
}
