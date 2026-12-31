import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type BackgroundSession, findPresent, openInTerminal, stopCommands, stopLeadSessions } from "./background.ts";
import type { Context } from "./commands.ts";
import { findDomain } from "./config.ts";
import { warnWithoutDaemon } from "./daemon-status.ts";
import { OrcError, UsageError } from "./errors.ts";
import { replaceFile } from "./files.ts";
import { askForHandoff, dropRequests, editHandoff, firstPrompt, type Handoff, handoffFiles, readHandoff, retireHandoff, writeHandoff } from "./handoff.ts";
import { findProgram, resumeOptions, startClaude } from "./launch.ts";
import { checkPrompt } from "./new.ts";
import { composePersona } from "./persona.ts";
import { asksUser, readPresent } from "./present.ts";
import { inputBoxText } from "./screen.ts";
import { formatAge, lockSessions } from "./sessions.ts";
import { LEAD, type LeadState, readStates, removeState, type Result, resultOf, sessionFiles, type SessionState, writeState } from "./state.ts";
import { conversationToResume, leadIdentity, leadTranscripts, leaveConversations, newestConversation } from "./transcript.ts";

/** orc lead start|stop|restart|handoff|new <domain> [--no-handoff] */
export async function runLead(args: string[], context: Context): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { "no-handoff": { type: "boolean", default: false } },
  });
  const [action = "", name, ...rest] = positionals;
  if (!["start", "stop", "restart", "handoff", "new"].includes(action) || name === undefined || rest.length > 0) {
    throw new UsageError("expected start, stop, restart, handoff or new, and one <domain>");
  }
  if (values["no-handoff"] && action !== "new") throw new UsageError('--no-handoff belongs to "orc lead new"');
  if (context.config.scope !== undefined) throw new OrcError("only the user can start, stop or replace a lead");
  const domain = findDomain(context.config, name).name;
  if (action === "start") await startLead(context, domain);
  else if (action === "stop") await stopLead(context, domain);
  else if (action === "restart") await restartLead(context, domain);
  else if (action === "handoff") await requestHandoff(context, domain);
  else await replaceLead(context, domain, values["no-handoff"] ? "none" : "file");
}

async function startLead(context: Context, domain: string): Promise<void> {
  const { config, tmux, print } = context;
  const label = `${domain}/${LEAD}`;
  await lockSessions(config.home, domain, async () => {
    if ((await tmux.listSessions(domain)).includes(LEAD)) throw new OrcError(`${label} already runs`);
    const launch = await launchLead(context, domain);
    if (launch === "attached") print(`opened ${label}, which runs in the background of Claude Code`);
    else print(`started ${label} (${launch === "resumed" ? "continues the last conversation" : "new conversation"})`);
  });
  print(`  attach  orc attach ${label}`);
  await warnWithoutDaemon(context);
}

/** "attached": the present conversation ran in the background of Claude Code, and orc opened it there. */
export type Launch = "new" | "resumed" | "attached";

/**
 * Starts the claude of a lead. The caller has the lock for the sessions of the domain. `result` is the answer that
 * the lead gave before its session was gone.
 */
export async function launchLead(context: Context, domain: string, result?: Result): Promise<Launch> {
  const { config, env } = context;
  findProgram("orc", env); // The lead calls it by name.

  const background = await findPresent(context, leadIdentity(config.home, domain));
  if (background) {
    await openLead(context, domain, background);
    return "attached";
  }
  const directory = join(config.home, domain);
  mkdirSync(join(directory, "state"), { recursive: true });
  const now = new Date().toISOString();
  const state: LeadState = { role: "lead", domain, directory, created: now, changed: now, status: "starting", result };
  // A state file can be left from before a reboot.
  writeState(sessionFiles(config.home, domain, LEAD).state, state);

  const conversation = dropUsedPrompt(context, domain);
  await startClaude(context, findDomain(config, domain), LEAD, state, resumeOptions(conversation));
  return conversation === undefined ? "new" : "resumed";
}

/** Opens a lead that runs in the background. It can be without a state file. */
async function openLead(context: Context, domain: string, background: BackgroundSession): Promise<void> {
  const { home } = context.config;
  const now = new Date().toISOString();
  const old = readStates(home, domain).get(LEAD) ?? { status: "exited", changed: now };
  await openInTerminal(context, LEAD, { ...old, role: "lead", domain, directory: join(home, domain), created: now }, background);
  dropUsedPrompt(context, domain);
}

/**
 * Removes the first prompt of a lead if its conversation has begun, because the handoff must not run again.
 * Until then the prompt stays for the next start: the lead ended before Claude got it. Returns the id of the
 * conversation if it has begun.
 */
function dropUsedPrompt({ config, env }: Context, domain: string): string | undefined {
  const conversation = conversationToResume(leadTranscripts(env, join(config.home, domain)));
  if (conversation !== undefined) rmSync(sessionFiles(config.home, domain, LEAD).prompt, { force: true });
  return conversation;
}

/** Also stops the lead in the background. The conversation stays in the transcripts of Claude Code, so the next start continues it. */
async function stopLead(context: Context, domain: string): Promise<void> {
  const { config, tmux, print } = context;
  const label = `${domain}/${LEAD}`;
  await lockSessions(config.home, domain, async () => {
    const running = (await tmux.listSessions(domain)).includes(LEAD);
    const hasState = readStates(config.home, domain).has(LEAD);
    if (running) await tmux.killSession(domain, LEAD);
    const { stopped, left } = await stopLeadSessions(context, leadIdentity(config.home, domain));
    if (!running && !hasState && stopped.length + left.length === 0) throw new OrcError(`${domain} has no lead`);
    dropUsedPrompt(context, domain);
    if (hasState) removeState(config.home, domain, LEAD);
    if (left.length > 0) throw new OrcError(`closed the terminal of ${label}, but it still runs in the background of Claude Code (run ${stopCommands(left)})`);
  });
  print(`stopped ${label}`);
}

/** Stops the lead and starts it again with the same conversation, so that it gets the present persona, memory and rights. */
async function restartLead(context: Context, domain: string): Promise<void> {
  const { config, tmux, print, warn } = context;
  const { home } = config;
  const label = `${domain}/${LEAD}`;
  // One lock for the stop and the start, so that the daemon does not start the lead in between.
  await lockSessions(home, domain, async () => {
    const running = (await tmux.listSessions(domain)).includes(LEAD);
    const state = readStates(home, domain).get(LEAD);
    const isAlive = running || (await findPresent(context, leadIdentity(home, domain))) !== undefined;
    if (!state || !isAlive) throw new OrcError(`${label} does not run (start it with "orc lead start ${domain}")`);
    // The screen can show a question that no hook told.
    const present = await readPresent(context, { domain, name: LEAD, running, state });
    if (asksUser(present) || asksUser(state)) throw new OrcError(`${label} has a question for you (answer it first)`);
    if (isInTurn(state)) throw new OrcError(`${label} is in the middle of a turn (wait until it is done)`);
    checkStart(context, domain);

    // The state file stays until the start replaces it. After an error, the daemon starts the lead again.
    if (running) await tmux.killSession(domain, LEAD);
    const { left } = await stopLeadSessions(context, leadIdentity(home, domain));
    if (left.length > 0) throw new OrcError(`the old ${label} still runs in the background of Claude Code (run ${stopCommands(left)}, then "orc lead start ${domain}")`);
    if (present.backgroundTasks) warn(`${present.backgroundTasks} background task(s) of ${label} ended with it`);
    const launch = await launchLead(context, domain, resultOf(state));
    print(`restarted ${label} (${launch === "new" ? "new conversation, because the old one had no message" : "continues the conversation"})`);
  });
  await warnWithoutDaemon(context);
}

/** Finds the usual problems of a start, because after the stop of the old lead there is none. */
function checkStart({ config, env }: Context, domain: string): void {
  for (const program of ["orc", "claude"]) findProgram(program, env);
  composePersona(config.home, findDomain(config, domain), "lead");
}

/** Makes sure that the terminal shows the lead, because the daemon pastes messages there. Returns false if the lead does not run. */
async function showLead(context: Context, domain: string): Promise<boolean> {
  const { tmux } = context;
  const running = (await tmux.listSessions(domain)).includes(LEAD);
  if (running && inputBoxText(await tmux.captureScreen(domain, LEAD)) !== undefined) return true;
  const background = await findPresent(context, leadIdentity(context.config.home, domain));
  if (!background) return running;
  // After the left arrow, the terminal shows the list of agents, and the lead runs in the background.
  if (running) await tmux.killSession(domain, LEAD);
  await openLead(context, domain, background);
  return true;
}

/** Asks the lead to write what the next lead must know. The daemon delivers the request when the lead is idle. */
export async function requestHandoff(context: Context, domain: string): Promise<void> {
  const { config, print } = context;
  const label = `${domain}/${LEAD}`;
  await lockSessions(config.home, domain, async () => {
    if (!(await showLead(context, domain))) {
      throw new OrcError(`${label} does not run (start it with "orc lead start ${domain}", or replace it with "orc lead new ${domain} --no-handoff")`);
    }
    askForHandoff(config.home, domain);
  });
  print(`asked ${label} to write the handoff`);
  print(`  file  ${handoffFiles(config.home, domain).present}`);
  print(`  next  orc lead new ${domain}    (when the lead is done, and you have read the file)`);
  await warnWithoutDaemon(context);
}

/**
 * Stops the lead, if it runs, and starts one with a new conversation. The handoff is the file as it is, nothing, or
 * the file with the text of the user. Then `written` is the version that the user has read.
 */
export async function replaceLead(context: Context, domain: string, source: "file" | "none" | Handoff): Promise<void> {
  const { config, tmux, env, print } = context;
  const { home } = config;
  const label = `${domain}/${LEAD}`;
  const files = handoffFiles(home, domain);
  // One lock for the stop and the start, so that the daemon does not start the old lead in between.
  await lockSessions(home, domain, async () => {
    const running = (await tmux.listSessions(domain)).includes(LEAD);
    const state = readStates(home, domain).get(LEAD);
    if (state && isInTurn(state) && (running || (await findPresent(context, leadIdentity(home, domain))))) {
      throw new OrcError(`${label} is in the middle of a turn, and it could be writing the handoff (wait until it is done, or run "orc lead stop ${domain}" first)`);
    }
    const present = readHandoff(home, domain);
    if (source !== "none" && !present) {
      throw new OrcError(`there is no handoff in ${files.present} (ask the lead for it with "orc lead handoff ${domain}", or run "orc lead new ${domain} --no-handoff")`);
    }
    const handoff = source === "none" ? undefined : source === "file" ? present : present && editHandoff(present, source);
    const transcript = newestConversation(env, join(home, domain));
    const prompt = firstPrompt(domain, handoff, transcript);
    if (prompt !== undefined) checkPrompt(prompt);
    checkStart(context, domain);

    // After the checks, but before the stop: a start that fails must not lose the text of the user.
    if (handoff && handoff !== present) writeHandoff(home, domain, handoff.text);
    // The state file stays until the start replaces it. Without it, the reports of workers would be lost.
    if (running) await tmux.killSession(domain, LEAD);
    const { left } = await stopLeadSessions(context, leadIdentity(home, domain));
    // Two leads would work with the same files. The state is still there, so the daemon opens the old one again.
    if (left.length > 0) throw new OrcError(`there is no new lead, because the old one still runs in the background of Claude Code (run ${stopCommands(left)}, then try again)`);
    dropRequests(home, domain);
    await launchNewLead(context, domain, prompt);
    const retired = retireHandoff(home, domain);
    print(`started ${label} (new conversation)`);
    const use = handoff ? `written ${formatAge(Date.now() - Date.parse(handoff.written))} ago` : "not used";
    if (retired) print(`  handoff     ${use}, now in ${files.old}`);
    if (transcript !== undefined) print(`  transcript  ${transcript} (the old conversation)`);
  });
  print(`  attach      orc attach ${label}`);
  await warnWithoutDaemon(context);
}

/** Launches a lead that does not continue the old conversation. After an error, that is the present one again. */
async function launchNewLead(context: Context, domain: string, prompt: string | undefined): Promise<void> {
  const { home } = context.config;
  const promptFile = sessionFiles(home, domain, LEAD).prompt;
  if (prompt === undefined) rmSync(promptFile, { force: true });
  else replaceFile(promptFile, prompt);
  const bringBack = leaveConversations(join(home, domain));
  try {
    await launchLead(context, domain);
  } catch (error) {
    bringBack();
    rmSync(promptFile, { force: true });
    const hint = `The old conversation and the handoff are still there: run "orc lead new ${domain}" again, or "orc lead start ${domain}" to continue`;
    throw new OrcError(`${(error as Error).message}\n${hint}`);
  }
}

/** An error of the API ends a turn, so a lead that gets only errors can be replaced. */
function isInTurn({ status, reason }: SessionState): boolean {
  return status === "working" || (status === "waiting" && (reason === "permission" || reason === "input"));
}
