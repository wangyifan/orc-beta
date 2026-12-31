import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_DOMAIN, type Config, type Domain } from "./config.ts";
import { hookEvents } from "./hook.ts";
import { memoryDirectory, memoryRules } from "./memory.ts";
import { draftDirectory } from "./draft.ts";
import { filesDirectory, type Role, type SessionState } from "./state.ts";

const CLI = fileURLToPath(new URL("./cli.js", import.meta.url));
const HOOK_TIMEOUT_SECONDS = 10;

/**
 * Builds the content of the file for `claude --settings`. It adds to the settings of the user and
 * the repo, so orc never edits those files.
 */
export function sessionSettings(config: Config, domain: Domain, session: string, state: SessionState): object {
  const { role } = state;
  const checkout = state.role === "worker" ? domain.repos[state.repo] : undefined;
  return {
    hooks: hooks(role),
    // It records the limits of Claude, and prints the status line of the user. Claude Code merges the other fields of theirs.
    statusLine: { type: "command", command: [orc(), "statusline", ...[state.directory, checkout ?? state.directory].map(shellQuote)].join(" ") },
    permissions: sessionPermissions(config, domain, session, role, state.role === "worker" ? state.board : undefined),
    // Claude Code keys its own memory by the main checkout, so all workers of a repo would share it.
    autoMemoryEnabled: false,
    env: {
      // A session in the background runs in a daemon of Claude Code, with the environment of the session that started
      // the daemon. Without this, its hooks and its `orc` would act for that other session.
      ...sessionEnv(config, domain.name, session),
      // This variable wins over --effort. It can come from the shell of the user, the daemon or the settings of a repo.
      ...(role === "worker" && state.effort && { CLAUDE_CODE_EFFORT_LEVEL: "" }),
    },
  };
}

export interface Permissions {
  allow: string[];
  deny: string[];
}

export function sessionPermissions(config: Config, domain: Domain, session: string, role: Role, board?: string): Permissions {
  const memory = memoryRules(config, domain.name, role);
  const files = configRules(config, domain.name, role);
  const allow = [...domain.allow, ...memory.allow, ...files.allow];
  if (role === "lead") allow.push("Bash(orc *)", ...readRepos([domain]));
  // orc itself refuses another board. All other commands of orc still need a question.
  if (board !== undefined) allow.push("Bash(orc post *)", "Bash(orc board)", "Bash(orc board *)");
  // The user added these files to a prompt of this session. Other files outside of its directory still need a question.
  allow.push(`Read(/${filesDirectory(config.home, domain.name, session)}/**)`);
  return { allow, deny: [...memory.deny, ...files.deny] };
}

function readRepos(domains: Domain[]): string[] {
  return [...new Set(domains.flatMap(({ repos }) => Object.values(repos)))].map((path) => `Read(/${path}/**)`);
}

/**
 * No agent writes the live config. The lead of CONFIG_DOMAIN writes a draft, and `orc config approve` of the user makes
 * it live. These rules have the same limits as those of the memory.
 */
function configRules(config: Config, domain: string, role: Role): Permissions {
  const live = ["config.yaml", "domains/**", "personas/**", "config.git/**"].map((path) => `/${join(config.home, path)}`);
  const deny = live.map((path) => `Edit(${path})`);
  if (domain !== CONFIG_DOMAIN || role !== "lead") return { allow: [], deny };
  // It needs the repos and the memory of a domain to write a good persona for it.
  const read = [...live.map((path) => `Read(${path})`), `Read(/${memoryDirectory(config.home)}/**)`, ...readRepos(Object.values(config.allDomains))];
  return { allow: [...read, `Edit(/${draftDirectory(config.home)}/**)`], deny };
}

/** Tells the hooks and the `orc` of a session who they are. */
export function sessionEnv(config: Config, domain: string, session: string): Record<string, string> {
  return { ORC_HOME: config.home, ORC_DOMAIN: domain, ORC_SESSION: session };
}

/** Absolute paths, because the PATH of a hook can have another version of node. */
function orc(): string {
  return `${shellQuote(process.execPath)} ${shellQuote(CLI)}`;
}

function hooks(role: Role): object {
  return Object.fromEntries(
    Object.entries(hookEvents(role)).map(([event, matcher]) => [
      event,
      [{ matcher, hooks: [{ type: "command", command: `${orc()} hook ${event}`, timeout: HOOK_TIMEOUT_SECONDS }] }],
    ]),
  );
}

function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}
