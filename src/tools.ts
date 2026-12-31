/** What orc calls the tools whose own name says nothing to the user. */
const NAMES: Record<string, string> = { EnterPlanMode: "Plan mode", ExitPlanMode: "Plan", AskUserQuestion: "Question" };
const MAX_TITLE = 100;

/** The name of a tool for the user. A tool of an MCP server is "mcp__<server>__<tool>". */
export function toolName(tool: string): string {
  const [, server, name] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? [];
  if (server !== undefined) return `${server} · ${name}`;
  return Object.hasOwn(NAMES, tool) ? NAMES[tool]! : tool;
}

/** Returns the heading at the start of a plan, or undefined if there is none or if it is long. */
export function planTitle(plan: unknown): string | undefined {
  if (typeof plan !== "string") return undefined;
  const heading = /^#+ +(.+)/.exec(plan.trim())?.[1] ?? "";
  // The place for the title shows no Markdown and already says that this is a plan.
  const title = heading.replace(/[*`]/g, "").replace(/^plan: */i, "").trim();
  return title !== "" && title.length <= MAX_TITLE ? title : undefined;
}

/** The first question in the input of AskUserQuestion. */
export function firstQuestion({ questions }: Record<string, unknown>): string | undefined {
  const first: unknown = Array.isArray(questions) ? questions[0]?.question : undefined;
  return typeof first === "string" ? first : undefined;
}
