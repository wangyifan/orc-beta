import { accessSync, constants, existsSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { workersOn } from "./board.ts";
import type { Context } from "./commands.ts";
import type { Domain } from "./config.ts";
import { OrcError } from "./errors.ts";
import { type BoardMember, composePersona } from "./persona.ts";
import { sessionEnv, sessionSettings } from "./settings.ts";
import { type SessionState, sessionFiles } from "./state.ts";
import { noteLaunch } from "./transcript.ts";

/**
 * The options that continue a conversation. Not `--continue`: it takes the file with the latest time, and that can be an
 * old conversation. Claude Code records the system prompt of a conversation, and "off" makes it read the present persona
 * and memory index.
 */
export function resumeOptions(conversation: string | undefined): string[] {
  return conversation === undefined ? [] : ["--resume", conversation, "--system-prompt-snapshot", "off"];
}

/** Starts claude in a new tmux session, with the settings, persona and prompt of the session. */
export async function startClaude(
  { config, tmux, env }: Pick<Context, "config" | "tmux" | "env">,
  domain: Domain,
  session: string,
  state: SessionState,
  options: string[] = [],
): Promise<void> {
  const files = sessionFiles(config.home, domain.name, session);
  writeFileSync(files.settings, JSON.stringify(sessionSettings(config, domain, session, state), null, 2));
  writeFileSync(files.persona, composePersona(config.home, domain, state.role, boardOf(config.home, session, state)));
  const settings = ["--settings", files.settings, "--append-system-prompt-file", files.persona];
  let command = [findProgram("claude", env), ...options, ...workerOptions(state), ...settings];
  if (existsSync(files.prompt)) command = withPrompt(command, files.prompt);
  noteLaunch(files.starts);
  await tmux.newSession(domain.name, session, state.directory, sessionEnv(config, domain.name, session), command);
}

function boardOf(home: string, session: string, state: SessionState): BoardMember | undefined {
  if (state.role !== "worker" || state.board === undefined) return undefined;
  return { board: state.board, others: workersOn(home, state.domain, state.board).filter((name) => name !== session) };
}

/** Opens a session that runs in the background of Claude Code in a new tmux session. Its turn goes on. */
export async function attachClaude({ config, tmux, env }: Context, state: SessionState, session: string, id: string): Promise<void> {
  const { domain, directory } = state;
  await tmux.newSession(domain, session, directory, sessionEnv(config, domain, session), [findProgram("claude", env), "attach", id]);
}

/** Needed at each start: a conversation that continues does not keep the effort. A lead has the settings of the user. */
function workerOptions(state: SessionState): string[] {
  if (state.role !== "worker") return [];
  const { model, effort } = state;
  return [...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : [])];
}

/**
 * The prompt is a startup argument, not pasted input: a paste must guess when the TUI is ready, and
 * an early Enter answers "No, exit" in the folder trust dialog. The shell reads the prompt from a
 * file because tmux limits a command to 16 KiB.
 */
function withPrompt(command: string[], file: string): string[] {
  return ["sh", "-c", 'prompt=$(cat "$1"); shift; exec "$@" -- "$prompt"', "sh", file, ...command];
}

// An absolute path, because a running tmux server can have a different PATH.
export function findProgram(name: string, env: NodeJS.ProcessEnv): string {
  for (const directory of (env.PATH ?? "").split(delimiter)) {
    const path = join(directory, name);
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      // Not in this directory.
    }
  }
  throw new OrcError(`cannot find "${name}" on PATH`);
}
