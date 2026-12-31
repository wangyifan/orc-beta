import type { ContextView } from "../web/api.ts";
import { h } from "./dom.ts";
import { type Level, levelOf, meter, NEARLY_FULL } from "./meter.ts";

const LIMITS = { high: 40, full: 60 };

/** What the top bar says about the context window. Without the size of the window, there is no percentage. */
export interface ContextTexts {
  /** 0 to 100 */
  percent?: number | undefined;
  /** Absent without a percentage. */
  level?: Level | undefined;
  /** For example "333k/1M". */
  tokens: string;
  /** With all digits. */
  tooltip: string;
  /** For screen readers. */
  spoken: string;
}

export function contextTexts({ used, size }: ContextView): ContextTexts {
  const [short, exact] = [shortNumber(used), used.toLocaleString("en-US")];
  if (size === undefined) return { tokens: short, tooltip: `Context window: ${exact} tokens`, spoken: `Context: ${short} tokens` };
  const percent = Math.round((used / size) * 100);
  return {
    percent,
    level: levelOf(percent, LIMITS),
    tokens: `${short}/${shortNumber(size)}`,
    tooltip: `Context window: ${exact} of ${size.toLocaleString("en-US")} tokens (${percent}%)`,
    spoken: `Context ${percent}% full, ${short} of ${shortNumber(size)} tokens`,
  };
}

/** "850", "333k", "1M", "1.5M" */
export function shortNumber(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  // 999,500 is "1M" and not "1000k".
  if (tokens < 999_500) return `${Math.round(tokens / 1000)}k`;
  return `${Number((tokens / 1_000_000).toFixed(1))}M`;
}

/**
 * Shows how full the context window of a session is. It is one image with a label: a screen reader reads it when the user
 * gets there, and says nothing when the number changes.
 */
export class ContextMeter {
  readonly element = h("span", { class: "context", role: "img", hidden: true });
  private shown = "";

  update(context: ContextView | null): void {
    // An update without a change would close the tooltip.
    const json = JSON.stringify(context);
    if (json === this.shown) return;
    this.shown = json;
    this.element.hidden = context === null;
    if (!context) return;
    const { percent, level, tokens, tooltip, spoken } = contextTexts(context);
    this.element.title = tooltip;
    this.element.setAttribute("aria-label", spoken);
    this.element.classList.toggle("strong", percent !== undefined && percent >= NEARLY_FULL);
    const parts = percent === undefined ? [] : [meter(percent, level), h("span", { class: "percent" }, `${percent}%`)];
    this.element.replaceChildren(...parts, h("span", { class: "tokens" }, tokens));
  }
}
