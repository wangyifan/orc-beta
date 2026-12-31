import { parseArgs } from "node:util";
import type { Context } from "./commands.ts";
import { readControl, releaseControl } from "./control.ts";
import { warnWithoutDaemon } from "./daemon-status.ts";
import { OrcError } from "./errors.ts";
import { findSession } from "./sessions.ts";

/** orc release <session> */
export async function runRelease(args: string[], context: Context): Promise<void> {
  const { config, print } = context;
  if (config.scope !== undefined) throw new OrcError("only the user can release a session");
  const { domain, name } = await findSession(context, parseArgs({ args, allowPositionals: true }).positionals);
  if (!readControl(config.home, domain, name)) throw new OrcError(`you do not control ${domain}/${name}`);
  releaseControl(config.home, domain, name);
  print(`released ${domain}/${name} to its lead`);
  await warnWithoutDaemon(context);
}
