import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { replaceFile } from "./files.ts";

/**
 * How much of the limits of Claude is used. The status line of each session reports it, and one file in the home of orc
 * has it for all sessions. A report does not say to which account it belongs, or how old it is.
 */

/** The windows that orc records, by their names in the status line. */
const WINDOWS = ["five_hour", "seven_day"] as const;
type WindowName = (typeof WINDOWS)[number];

export interface UsedWindow {
  /** In percent, from 0 to 100. */
  used: number;
  /** Epoch seconds. */
  resets: number;
  /** ISO 8601 time of the first report with this number. */
  time: string;
}

export type Usage = Partial<Record<WindowName, UsedWindow>>;

/** The numbers of one account in one weekly window. */
interface Period extends Usage {
  /** ISO 8601 time of its first report. */
  id: string;
  /** The key of the account. Absent until Claude Code has told it, see account.ts. */
  account?: string;
}

/** The field `rate_limits` of the status line. Each part can be absent. */
export type RateLimits = Partial<Record<string, { used_percentage?: unknown; resets_at?: unknown } | null>>;

/** Two answers can give the same reset with a small difference. */
const SAME_RESET_SECONDS = 60;
const LOCK_TRIES = 25;
const LOCK_TRY_MS = 20;

export function usageFile(home: string): string {
  return join(home, "usage.json");
}

/**
 * Adds a report to the file. An old report changes nothing. Returns the id of the period if the report brought a new
 * number and nobody knows the account of the period.
 */
export async function recordUsage(home: string, limits: RateLimits | undefined, now = new Date()): Promise<string | undefined> {
  // Most reports have nothing new. They need no lock.
  if (!merge(readPeriods(home), limits, now)) return undefined;
  return change(home, (periods) => {
    const merged = merge(periods, limits, now);
    return merged && [merged.periods, merged.changed.account === undefined ? merged.changed.id : undefined];
  });
}

/** Notes the account of a period. */
export async function recordAccount(home: string, id: string, account: string): Promise<void> {
  await change(home, (periods) => {
    const isOpen = (period: Period) => period.id === id && period.account === undefined;
    return periods.some(isOpen) ? [periods.map((period) => (isOpen(period) ? { ...period, account } : period)), undefined] : undefined;
  });
}

/**
 * Returns what orc knows about an account at a time. A window is absent if its last known reset is over: nobody has
 * reported the next window yet.
 */
export function readUsage(home: string, account: string, now = new Date()): Usage {
  const periods = readPeriods(home).filter((period) => period.account === account);
  // A later period is the present one, also if its reset is earlier. A report with one window keeps the other one.
  const latest = (name: WindowName) => periods.findLast((period) => isOpen(period[name], now))?.[name];
  return Object.fromEntries(WINDOWS.flatMap((name) => latest(name) ? [[name, latest(name)]] : []));
}

/**
 * The reset of the weekly window tells the periods apart, because each account has its own. Inside a period, the use of a
 * window only grows and its reset only moves on. So a smaller number is an old one. Without the weekly window, the reset
 * of the other one must do.
 */
function merge(periods: Period[], limits: RateLimits | undefined, now: Date): { periods: Period[]; changed: Period } | undefined {
  const report = parseLimits(limits, now);
  const { five_hour: short, seven_day: week } = report;
  if (!short && !week) return undefined;
  const live = periods.filter((period) => WINDOWS.some((name) => isOpen(period[name], now)));
  const old = live.findLast((period) => (week ? hasSameReset(period.seven_day, week) : hasSameReset(period.five_hour, short)));
  const newer = Object.fromEntries(
    WINDOWS.flatMap((name) => {
      const [before, after] = [old?.[name], report[name]];
      if (!after || (before && !isNewer(before, after))) return [];
      return [[name, before && hasSameReset(before, after) ? { ...after, resets: before.resets } : after]];
    }),
  );
  if (Object.keys(newer).length === 0) return undefined;
  const changed: Period = { ...(old ?? { id: now.toISOString() }), ...newer };
  return { periods: old ? live.map((period) => (period === old ? changed : period)) : [...live, changed], changed };
}

function isNewer(before: UsedWindow, after: UsedWindow): boolean {
  return hasSameReset(before, after) ? after.used > before.used : after.resets > before.resets;
}

function hasSameReset(a: UsedWindow | undefined, b: UsedWindow | undefined): boolean {
  return a !== undefined && b !== undefined && Math.abs(a.resets - b.resets) <= SAME_RESET_SECONDS;
}

function isOpen(window: UsedWindow | undefined, now: Date): boolean {
  return window !== undefined && window.resets * 1000 > now.getTime();
}

function parseLimits(limits: RateLimits | undefined, now: Date): Usage {
  return Object.fromEntries(
    WINDOWS.flatMap((name) => {
      const { used_percentage: used, resets_at: resets } = limits?.[name] ?? {};
      if (typeof used !== "number" || typeof resets !== "number") return [];
      const window = { used, resets, time: now.toISOString() };
      return isOpen(window, now) ? [[name, window]] : [];
    }),
  );
}

/** The file has no other use, so a file that nobody can read counts as empty. The next report replaces it. */
function readPeriods(home: string): Period[] {
  try {
    const { periods } = JSON.parse(readFileSync(usageFile(home), "utf8"));
    return Array.isArray(periods) ? periods : [];
  } catch {
    return [];
  }
}

/** Reads and writes under a lock, so that no session writes over the newer number of another one. */
async function change<T>(home: string, action: (periods: Period[]) => [Period[], T] | undefined): Promise<T | undefined> {
  const { tryLock } = await import("./lock.ts");
  for (let i = 0; i < LOCK_TRIES; i++) {
    const unlock = await tryLock(home, "usage");
    if (!unlock) {
      await sleep(LOCK_TRY_MS);
      continue;
    }
    try {
      const changed = action(readPeriods(home));
      if (!changed) return undefined;
      const [periods, result] = changed;
      replaceFile(usageFile(home), `${JSON.stringify({ periods }, null, 2)}\n`, 0o600);
      return result;
    } finally {
      await unlock();
    }
  }
  throw new Error("cannot lock the file with the usage");
}
