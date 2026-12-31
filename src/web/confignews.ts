import { createHash } from "node:crypto";
import type { Context } from "../commands.ts";
import type { WebConfig } from "../config.ts";
import { type Draft, readDraft, readLiveFiles } from "../draft.ts";
import { findOpenEffects } from "../effects.ts";
import type { ConfigNews, DomainView, Overview } from "./api.ts";

/**
 * What the page of the lead that drafts the config gets each second. It starts no process. The draft itself is another
 * request, because its data needs git. `started` is the config from the start of `orc web`.
 */
export function readConfigNews({ config, env }: Pick<Context, "config" | "env">, started: WebConfig, { domains }: Overview): ConfigNews {
  return { draft: draftVersion(config.home, domains), ...findOpenEffects(config, env, started) };
}

/** Changes with all that the page shows of the draft, except the repos. Never throws: the page asks for the draft and gets the reason. */
function draftVersion(home: string, domains: DomainView[]): string | undefined {
  let draft: Draft | undefined;
  let live: [string, string][];
  try {
    draft = readDraft(home);
    if (!draft) return undefined;
    live = [...readLiveFiles(home)];
  } catch (error) {
    return hash((error as Error).message);
  }
  // A domain in use cannot be removed.
  const uses = domains.map(({ name, lead, workers }) => [name, lead ? lead.status !== "exited" : null, workers.map(({ name }) => name)]);
  return hash([draft.id, draft.others, live, uses]);
}

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}
