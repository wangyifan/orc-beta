import { COMMANDS, type Command } from "./commands.ts";
import { limitToDomain, loadConfig, orcHome } from "./config.ts";
import { OrcError, UsageError } from "./errors.ts";
import { Tmux } from "./tmux.ts";
import { orcVersion } from "./version.ts";

export interface Io {
  env: NodeJS.ProcessEnv;
  out: (line: string) => void;
  err: (line: string) => void;
}

/**
 * Runs one command and returns the exit code.
 * Every failure returns 1, never 2: Claude Code treats exit 2 from a hook as "block".
 */
export async function main(argv: string[], io: Io, commands: Command[] = COMMANDS): Promise<number> {
  const [name, ...args] = argv;
  if (name === undefined || name === "--help" || name === "-h" || name === "help") {
    io.out(help(commands));
    return name === undefined ? 1 : 0;
  }
  if (name === "--version") {
    io.out(await orcVersion());
    return 0;
  }
  const command = commands.find((candidate) => candidate.name === name);
  try {
    if (!command) throw new OrcError(`unknown command "${name}" (run "orc --help")`);
    if (args[0] === "--help" || args[0] === "-h") {
      io.out(`usage: orc ${usage(command)}\n\n${command.summary}`);
      return 0;
    }
    const home = orcHome(io.env);
    if (command.early && (command.early.args ?? args.join(" ")) === args.join(" ")) {
      await command.early.run(args, { home, env: io.env, print: io.out });
      return 0;
    }
    const all = loadConfig(home);
    const config = io.env.ORC_DOMAIN ? limitToDomain(all, io.env.ORC_DOMAIN) : all;
    if (!command.run) throw new OrcError(`"${name}" is not implemented yet (${command.issue})`);
    await command.run(args, { config, tmux: new Tmux(), env: io.env, print: io.out, warn: (line) => io.err(`warning: ${line}`) });
    return 0;
  } catch (error) {
    const usageError = error instanceof UsageError || isParseArgsError(error);
    if (!usageError && !(error instanceof OrcError)) throw error;
    io.err(`orc: ${error.message}`);
    if (usageError && command) io.err(`usage: orc ${usage(command)}`);
    return 1;
  }
}

// node:util parseArgs throws a TypeError with one of these codes for bad user input.
function isParseArgsError(error: unknown): error is Error {
  return error instanceof Error && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS_");
}

function usage(command: Command): string {
  return `${command.name} ${command.args}`.trimEnd();
}

function help(commands: Command[]): string {
  const width = Math.max(...commands.map((command) => usage(command).length));
  const lines = commands.map((command) => {
    const pending = command.run || command.early ? "" : ` [${command.issue}]`;
    return `  ${usage(command).padEnd(width)}  ${command.summary}${pending}`;
  });
  return [
    "usage: orc <command> [args]",
    "       orc --version",
    "",
    "commands ([HAR-nn] = not implemented yet):",
    ...lines,
    "",
    "Config: ~/.orc (set ORC_HOME to use another directory)",
  ].join("\n");
}
