import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { type Dialog, hash, lettersOf } from "./dialog.ts";
import type { SessionState } from "./state.ts";
import { parseRecord, readTail, sessionTranscript } from "./transcript.ts";

/** An open call is at the end of the transcript. A plan that starts further away than this is not found. */
const MAX_TAIL = 1024 * 1024;
/** In a narrow window, the screen has only the end of the name: "…73785ba8.md". */
const MIN_NAME = 8 + ".md".length;
const TOOL = "ExitPlanMode";

/**
 * Puts the full plan into the question that asks for its approval. The screen has only the end of a long plan.
 * If it is not sure that the plan is the one of this question, the dialog stays as the screen shows it.
 */
export function withPlan(env: NodeJS.ProcessEnv, state: SessionState | undefined, dialog: Dialog): Dialog {
  if (!dialog.plan || !state) return dialog;
  const { file, question } = dialog.plan;
  const plan = readPlan(env, state, file);
  if (plan === undefined) return dialog;
  // The title can be above the screen.
  const title = dialog.code ? dialog.text.slice(0, dialog.code[0]).trim() : "";
  const head = `${title || "Here is Claude's plan:"}\n\n`;
  return {
    ...dialog,
    // The next version of a long plan can have the same end, and the screen shows only the end.
    id: dialog.cut ? hash(dialog.id + plan) : dialog.id,
    topic: hash(lettersOf(plan)),
    text: `${head}${plan}\n\n${question}`,
    code: [head.length, head.length + plan.length],
    isMarkdown: true,
    cut: false,
  };
}

/** Returns the plan of the open question as Markdown, or undefined in case of doubt. */
function readPlan(env: NodeJS.ProcessEnv, state: SessionState, name: string): string | undefined {
  if (name.length < MIN_NAME) return undefined;
  const transcript = sessionTranscript(env, state);
  const { plan, planFilePath: path } = (transcript !== undefined && openCall(readTail(transcript, MAX_TAIL))) || {};
  if (typeof plan !== "string" || typeof path !== "string" || !basename(path).endsWith(name)) return undefined;
  try {
    // The user can change the plan with Ctrl+G. Claude Code then writes the file, but not the transcript.
    return plan.trim() !== "" && readFileSync(path, "utf8").trim() === plan.trim() ? plan.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** Returns the input of the last call for the approval of a plan, if it has no result and no prompt came after it. */
function openCall(lines: string[]): Record<string, unknown> | undefined {
  const results = new Set<string | undefined>();
  for (const line of lines.reverse()) {
    const { type, isSidechain, message } = parseRecord(line) ?? {};
    if (isSidechain || !message || (type !== "user" && type !== "assistant")) continue;
    const { content = [] } = message;
    const blocks = typeof content === "string" ? [{ type: "text" }] : content;
    if (type === "user") {
      // After a crash, an old call stays without a result.
      if (blocks.some((block) => block.type !== "tool_result")) return undefined;
      for (const block of blocks) results.add(block.tool_use_id);
    }
    const call = type === "assistant" ? blocks.find(({ name }) => name === TOOL) : undefined;
    if (call) return results.has(call.id) ? undefined : call.input;
  }
  return undefined;
}
