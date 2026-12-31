import type { ChatRow, DialogView, ToolRow } from "../web/api.ts";

const withoutSpaces = (text: string) => text.replace(/\s+/g, "");

/**
 * Returns the tool call that the open question is about. It has no DOM, so that a test can run it. Claude can call several
 * tools at the same time, so the text of the question decides. The question of a subagent names none of them: then it is
 * the last one that has no result.
 */
export function waitingTool(rows: ChatRow[], dialog: Pick<DialogView, "text"> | undefined): (ChatRow & ToolRow) | undefined {
  // A call from before the last prompt is over, also if a crash left it without a result.
  const turn = rows.slice(rows.findLastIndex(({ kind }) => kind === "prompt") + 1);
  const open = turn.filter((row) => row.kind === "tool" && row.result === undefined) as (ChatRow & ToolRow)[];
  // The screen breaks long lines, and the summary of a long command ends with "…".
  const text = withoutSpaces(dialog?.text ?? "");
  const named = open.filter(({ summary }) => summary !== "" && text.includes(withoutSpaces(summary.replace(/…$/, ""))));
  // "ls" is also a part of a longer command.
  return named.sort((a, b) => a.summary.length - b.summary.length).at(-1) ?? open.at(-1);
}
