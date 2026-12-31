import type { Context } from "./commands.ts";
import { isLocked } from "./lock.ts";

/** The daemon holds this lock while it runs. */
export const DAEMON_LOCK = "daemon";

export async function warnWithoutDaemon({ config, warn }: Context): Promise<void> {
  if (await isLocked(config.home, DAEMON_LOCK)) return;
  warn('the daemon does not run, so nobody delivers messages or starts queued tasks (the user must run "orc daemon")');
}
