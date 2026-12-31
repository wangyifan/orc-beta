import { checkDraft } from "./check.ts";
import type { Context } from "./commands.ts";
import { diffTexts } from "./diff.ts";
import { type Draft, findConflicts, readDraft } from "./draft.ts";
import { findEffects } from "./effects.ts";
import type { ConfigDraftView } from "./web/api.ts";

/** Reads all that the user needs to decide about the draft. Returns undefined if there is no draft. It changes nothing. */
export async function readConfigDraft({ config: { home } }: Pick<Context, "config">): Promise<ConfigDraftView | undefined> {
  const draft = readDraft(home);
  return draft && viewDraft(home, draft);
}

export async function viewDraft(home: string, draft: Draft): Promise<ConfigDraftView> {
  const { id, message, base, files } = draft;
  const [{ config, problems }, changes] = await Promise.all([checkDraft(home, draft), diffTexts(base, files)]);
  return {
    id,
    message,
    files: changes.map(({ path, status, added, removed, hunks }) => ({ path, status, added, removed, hunks, uncommitted: false, text: files.get(path) })),
    problems,
    conflicts: findConflicts(home, draft),
    effects: problems.length === 0 ? findEffects(home, draft, config) : undefined,
  };
}
