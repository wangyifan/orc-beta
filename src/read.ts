import { parseArgs } from "node:util";
import type { Context } from "./commands.ts";
import { OrcError, UsageError } from "./errors.ts";
import { findSession } from "./sessions.ts";
import { readSession } from "./transcript.ts";

/** orc read <session> [--last N] */
export async function runRead(args: string[], context: Context): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { last: { type: "string", default: "1" } },
  });
  if (!/^[1-9]\d*$/.test(values.last)) throw new UsageError("--last must be a positive integer");
  const { domain, name, state } = await findSession(context, positionals);
  if (!state) throw new OrcError(`${domain}/${name} has no state file, so orc does not know its worktree`);

  const { answers, working } = readSession(context.env, state);
  if (answers.length === 0) throw new OrcError(`${domain}/${name} has no answer yet`);
  if (working) context.warn(`${domain}/${name} is still working, so this is not its answer to the last prompt`);
  context.print(answers.slice(-Number(values.last)).join("\n\n---\n\n"));
}
