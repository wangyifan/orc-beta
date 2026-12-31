import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { findPresent, openWorker } from "./background.ts";
import type { Context } from "./commands.ts";
import { findDomain } from "./config.ts";
import { readControl, TAGS } from "./control.ts";
import { OrcError, UsageError } from "./errors.ts";
import { resumeOptions, startClaude } from "./launch.ts";
import { checkText, readTextArgument, sendPrompt } from "./send.ts";
import { findSession, lockSessions } from "./sessions.ts";
import { LEAD, sessionFiles, writeState } from "./state.ts";
import { conversationToResume, sessionTranscripts, workerIdentity } from "./transcript.ts";

/** orc resume <session> [<text|@file>] */
export async function runResume(args: string[], context: Context): Promise<void> {
  // No parseArgs: there are no options, and the text can start with "-".
  const [address, input, ...rest] = args;
  if (address === undefined || rest.length > 0) throw new UsageError("expected <session> and at most one <text|@file> in quotes");
  const text = input === undefined ? undefined : readTextArgument(input);
  if (text !== undefined) checkText(text);
  const { config, env, print } = context;
  if (config.scope !== undefined && env.ORC_SESSION !== LEAD) throw new OrcError("only a lead can resume a worker");

  const { domain, name } = await findSession(context, [address]);
  const label = `${domain}/${name}`;
  let opened = false;
  await lockSessions(config.home, domain, async () => {
    // Again, because another command could have changed it before the lock.
    const { running, state } = await findSession(context, [label]);
    if (running) throw new OrcError(`${label} still runs`);
    if (state?.role !== "worker") throw new OrcError(`${label} is not a worker (use "orc lead start ${domain}")`);
    if (state.status === "queued") throw new OrcError(`${label} is still in the queue`);
    if (!existsSync(state.directory)) throw new OrcError(`${label} has no worktree any more (remove it with "orc rm ${label}")`);
    if (config.scope !== undefined && readControl(config.home, domain, name)) {
      throw new OrcError(`the user controls ${label} now, so only the user can resume it`);
    }

    const background = await findPresent(context, workerIdentity(config.home, name, state));
    if (background) {
      await openWorker(context, state, name, background);
      print(`opened ${label}, which runs in the background of Claude Code`);
      opened = true;
      return;
    }

    const conversation = conversationToResume(sessionTranscripts(env, state));
    const resumed = conversation !== undefined;
    const { prompt: file, state: stateFile } = sessionFiles(config.home, domain, name);
    // Without a conversation, the worker starts with its task. Otherwise the task must not run again.
    const task = !resumed && existsSync(file) ? readFileSync(file, "utf8") : undefined;
    const instruction = text && `${config.scope === undefined ? TAGS.user : TAGS.lead} ${text}`;
    const prompt = [task, instruction].filter((part) => part !== undefined).join("\n\n");
    if (prompt === "") rmSync(file, { force: true });
    else writeFileSync(file, prompt);

    writeState(stateFile, { ...state, status: "starting", reason: undefined, tool: undefined, message: undefined, changed: new Date().toISOString() });
    await startClaude(context, findDomain(config, domain), name, state, resumeOptions(conversation));
    print(`resumed ${label} (${resumed ? "continues the conversation" : "new conversation"})`);
  });
  if (!opened || text === undefined) return;
  try {
    await sendPrompt(context, label, text);
  } catch (error) {
    throw new OrcError(`${label} is open, but it did not get your text: ${(error as Error).message}`);
  }
}
