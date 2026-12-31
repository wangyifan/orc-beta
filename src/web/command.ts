import { once } from "node:events";
import { parseArgs } from "node:util";
import { askAccount, PresentAccount } from "../account.ts";
import type { Context } from "../commands.ts";
import { webAddress } from "../config.ts";
import { OrcError, UsageError } from "../errors.ts";
import { readToken } from "./auth.ts";
import { createWebServer } from "./server.ts";

/** orc web */
export async function runWeb(args: string[], { config, tmux, env, print }: Context): Promise<void> {
  if (parseArgs({ args, allowPositionals: true }).positionals.length > 0) throw new UsageError("expected no arguments");
  if (config.scope !== undefined) throw new OrcError("only the user can start the web UI");
  const { port, bind, tokenFile } = config.web;
  readToken(tokenFile, config.home); // Fail now, not at the first request.

  const account = new PresentAccount(() => askAccount(env));
  const servers = bind.map(() => createWebServer({ home: config.home, web: config.web, tmux, env, account, log: print }));
  try {
    for (const [i, address] of bind.entries()) {
      servers[i]?.server.listen(port, address);
      await once(servers[i]!.server, "listening");
      print(webAddress(address, port));
    }
  } catch (error) {
    for (const { stop } of servers) stop();
    throw new OrcError(`cannot start the web UI: ${(error as Error).message}`);
  }
  await new Promise((resolve) => process.once("SIGINT", resolve).once("SIGTERM", resolve));
  for (const { stop } of servers) stop();
}
