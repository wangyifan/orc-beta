import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Checked, checkDraft, checkFiles } from "./check.ts";
import type { Context } from "./commands.ts";
import { CONFIG_DOMAIN } from "./config.ts";
import { createDraft, type Draft, draftDirectory, findConflicts, MESSAGE, oldDraftDirectory, putDraftAside, readDraft, readLiveFiles, removeDraft, writeLiveFiles } from "./draft.ts";
import { findEffects } from "./effects.ts";
import { OrcError, UsageError } from "./errors.ts";
import { recordConfig } from "./history.ts";
import { withLock } from "./lock.ts";
import { viewDraft } from "./review.ts";
import { LEAD } from "./state.ts";
import type { ConfigEffects, ConfigFileView } from "./web/api.ts";
import { visible } from "./web/shared.ts";

const LOCK = "config";

/** orc config draft [--new] | check | diff | approve [<id>] | reject */
export async function runConfig(args: string[], context: Context): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { new: { type: "boolean", default: false } },
  });
  const [action = "", id, ...rest] = positionals;
  if (!["draft", "check", "diff", "approve", "reject"].includes(action) || (id !== undefined && action !== "approve") || rest.length > 0) {
    throw new UsageError("expected draft, check, diff, approve [<id>] or reject");
  }
  if (values.new && action !== "draft") throw new UsageError('--new belongs to "orc config draft"');
  const { config, print } = context;
  if (action === "check") return checkConfig(config.home, print);
  if (action === "diff") return showDraft(context);
  if (action === "draft") return startDraft(context, values.new);
  if (config.scope !== undefined) throw new OrcError(`only the user can ${action} a draft of the config`);
  await (action === "approve" ? approveDraft(context, id) : rejectDraft(context));
}

/** Checks the draft, or the live files if there is none. It needs no config, because a wrong one is what it is for. */
export async function checkConfig(home: string, print: Context["print"]): Promise<void> {
  const draft = readDraft(home);
  if (!draft) {
    requireNoProblem(await checkFiles(home, readLiveFiles(home)), `the live config in ${home}`);
    return print(`the live config in ${home} has no problem (there is no draft)`);
  }
  requireNoProblem(await checkDraft(home, draft), "the draft");
  requireNoConflict(home, draft);
  print(`the draft has no problem (${draft.changes.length === 0 ? "and no change" : `changes: ${draft.changes.join(", ")}`})`);
}

function requireNoProblem({ config, problems }: Checked, subject: string): Checked["config"] {
  if (problems.length === 0) return config;
  throw new OrcError(`${subject} has ${problems.length} problem${problems.length === 1 ? "" : "s"}\n${problems.map((problem) => `  ${problem}`).join("\n")}`);
}

function requireNoConflict(home: string, draft: Draft): void {
  const conflicts = findConflicts(home, draft);
  if (conflicts.length === 0) return;
  throw new OrcError(
    `somebody has changed these live files since the start of the draft: ${conflicts.join(", ")}. Nothing was overwritten (run "orc config draft --new" and make the change again there. The old draft stays in ${oldDraftDirectory(home)})`,
  );
}

async function startDraft({ config, env, print }: Context, isNew: boolean): Promise<void> {
  const { home, scope } = config;
  if (!Object.hasOwn(config.allDomains, CONFIG_DOMAIN)) {
    throw new OrcError(`there is no domain "${CONFIG_DOMAIN}", and only its lead writes drafts (the user adds it with "orc init", see "Changes with a draft" in docs/config.md of orc)`);
  }
  if (scope !== undefined && (scope !== CONFIG_DOMAIN || env.ORC_SESSION !== LEAD)) {
    throw new OrcError(`only the lead of ${CONFIG_DOMAIN} writes drafts (a lead can ask it with "orc mail ${CONFIG_DOMAIN} <text>")`);
  }
  await withLock(home, LOCK, async () => {
    const directory = draftDirectory(home);
    if (existsSync(directory)) {
      const old = isNew ? tryRead(home) : readDraft(home);
      if (old && isUntouched(old)) removeDraft(home);
      else if (isNew) print(`moved the old draft to ${putDraftAside(home)}`);
      else throw new OrcError(`there is a draft with changes in ${directory} (go on with it, or start again with "orc config draft --new")`);
    }
    createDraft(home);
    print(`created a draft in ${directory}`);
    print(`  edit    config.yaml, domains/<domain>.yaml and personas/<domain>.md there. A new file is a new domain or persona. A deleted file is a removal.`);
    print(`  reason  one line in ${join(directory, MESSAGE)}: what changes and why`);
    print(`  next    orc config check`);
  });
}

/** With --new, a broken draft is not in the way. */
function tryRead(home: string): Draft | undefined {
  try {
    return readDraft(home);
  } catch (error) {
    if (error instanceof OrcError) return undefined;
    throw error;
  }
}

function isUntouched({ changes, others, message }: Draft): boolean {
  return changes.length === 0 && others.length === 0 && message === "";
}

async function showDraft({ config: { home }, print }: Context): Promise<void> {
  const { id, message, files, problems, conflicts, effects } = await viewDraft(home, requireDraft(home));
  print(`draft ${id}: ${visible(message) || "(no message yet)"}`);
  if (files.length === 0) print("no changes");
  for (const file of files) printFile(file, print);
  if (problems.length > 0) print(`\nproblems:\n${problems.map((problem) => `  ${visible(problem)}`).join("\n")}`);
  if (conflicts.length > 0) print(`\nchanged by somebody else since the start of the draft: ${conflicts.join(", ")}`);
  if (files.length === 0 || problems.length > 0 || conflicts.length > 0 || !effects) return;
  print("\nafter the approval:");
  printEffects(effects, print);
  print(`\nthe user approves this version with: orc config approve ${id}`);
}

function printFile({ path, status, added, removed, hunks }: ConfigFileView, print: Context["print"]): void {
  print(`\n${visible(path)} (${status}, +${added} -${removed})`);
  const signs = { same: " ", added: "+", removed: "-" };
  for (const [i, { lines }] of hunks.entries()) {
    if (i > 0) print("  ...");
    for (const { kind, text } of lines) print(`  ${signs[kind]} ${visible(text)}`.trimEnd());
  }
}

function printEffects({ restartLeads, startLeads, restartWeb }: ConfigEffects, print: Context["print"]): void {
  const steps = [
    ...startLeads.map((domain) => `orc lead start ${domain}    (a new domain)`),
    ...restartLeads.map((domain) => `orc lead restart ${domain}    (the lead runs with the old config until then)`),
    ...(restartWeb === undefined ? [] : [`${restartWeb}    (for "web" in config.yaml)`]),
  ];
  for (const step of steps) print(`  ${step}`);
  if (steps.length === 0) print("  nothing to do, the change works at once");
}

/** With an id, it approves only the version that the user has seen. */
export async function approveDraft({ config: { home }, print, warn }: Context, id?: string): Promise<void> {
  await withLock(home, LOCK, async () => {
    // From here on, only this copy counts. The lead can write at any time.
    const draft = requireDraft(home);
    if (id !== undefined && id !== draft.id) throw new OrcError(`the draft has changed since you looked at it, so orc did not approve it (its id is ${draft.id} now, look at it again)`);
    if (draft.changes.length === 0) throw new OrcError("the draft has no changes");
    const config = requireNoProblem(await checkDraft(home, draft), "the draft");
    requireNoConflict(home, draft);
    const effects = findEffects(home, draft, config);

    // The files are what counts, so a problem of git stops nothing.
    const record = async (message: string, problem: string) => {
      try {
        await recordConfig(home, message);
      } catch (error) {
        warn(`${problem}: ${(error as Error).message}`);
      }
    };
    await record("Save the live files before an approved change", "the state before this change is not in the history");
    // Again, because git took its time. Nothing can come between this look and the first write.
    requireNoConflict(home, draft);
    writeLiveFiles(home, draft);
    await record(draft.message, "the change is live, but not in the history. The next approval saves it there");
    removeDraft(home);

    print(`approved: ${visible(draft.message)}`);
    for (const name of draft.changes) print(`  ${draft.files.has(name) ? (draft.base.has(name) ? "changed" : "added  ") : "removed"}  ${name}`);
    print("next:");
    printEffects(effects, print);
  });
}

async function rejectDraft({ config: { home }, print }: Context): Promise<void> {
  await withLock(home, LOCK, async () => {
    if (!existsSync(draftDirectory(home))) throw noDraft();
    const old = putDraftAside(home);
    print("rejected the draft");
    print(`  undo  mv ${old} ${draftDirectory(home)}    (until the next draft that is rejected or replaced)`);
  });
}

function requireDraft(home: string): Draft {
  const draft = readDraft(home);
  if (!draft) throw noDraft();
  return draft;
}

function noDraft(): OrcError {
  return new OrcError(`there is no draft of the config (the lead of ${CONFIG_DOMAIN} creates one with "orc config draft")`);
}
