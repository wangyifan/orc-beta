import { readdirSync, readFileSync } from "node:fs";
import { BlockList, isIP, isIPv6 } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseDocument } from "yaml";
import { OrcError } from "./errors.ts";
import { isMac, realPath } from "./macos.ts";
import type { Sound } from "./web/api.ts";
import { visible } from "./web/shared.ts";

/** Where the pings go. */
export interface SlackTarget {
  /** A channel ID, or a user ID for a direct message. */
  channel: string;
  /** The environment variable that has the bot token, so that no config file has a secret. */
  tokenEnv: string;
}

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** What a worker starts with. Without a value, the settings of Claude Code apply. */
export interface WorkerOptions {
  /** An alias, such as "opus", or a full name. */
  model?: string | undefined;
  effort?: Effort | undefined;
}

export interface Domain {
  /** The id: commands, paths, tmux, branches and all texts for agents use it. */
  name: string;
  /** What the page and Slack call the lead. Only for display, and two domains can have the same. Absent if it is the name. */
  displayName?: string | undefined;
  /** Repo name -> absolute path of the main checkout. */
  repos: Record<string, string>;
  /** Repo name -> files that git ignores and that `orc new` copies into a worktree. */
  copy: Record<string, string[]>;
  maxWorkers: number;
  /** Shell commands that a worker runs before it commits. */
  checks: string[];
  /** Gets a ping when a session needs attention. */
  slack?: SlackTarget | undefined;
  /** Claude Code permission rules that run without a prompt in every session of the domain. */
  allow: string[];
  /** The defaults for new workers, from the domain file and config.yaml. */
  worker: WorkerOptions;
  /**
   * The picture for the page: a path, the name of a robot, a flower or a bird of orc, or "none" for letters. Without it,
   * orc chooses a robot. Nobody has checked it yet, because a wrong value must not stop a command.
   */
  avatar?: string | undefined;
  /** The color next to a high picture, always as "#" and six hex digits, because the page uses it in a style. */
  avatarColor?: string | undefined;
}

/**
 * The domain whose lead drafts the changes of config.yaml, domains/ and personas/. It is a normal domain, and a machine
 * can be without it.
 */
export { CONFIG_DOMAIN } from "./web/shared.ts";

/** Where `orc web` listens, and who can log in. */
export interface WebConfig {
  port: number;
  /** IP addresses of this machine. */
  bind: string[];
  /** A file, not a value, so that no config file has a secret. */
  tokenFile: string;
  /** The paths of sound files for the page. Nobody has checked them yet, because a wrong file must not stop a command. */
  sounds: Partial<Record<Sound, string>>;
}

export const SOUNDS: Sound[] = ["question", "done"];

export interface Config {
  home: string;
  /** Worker cap across all domains. */
  maxWorkers: number;
  /** The domains that a command can act on. */
  domains: Record<string, Domain>;
  /** Every domain, for the few things that are global. */
  allDomains: Record<string, Domain>;
  web: WebConfig;
  /** Set if orc runs inside a session. Then "domains" has only the domain of that session. */
  scope?: string;
}

type Mapping = Record<string, unknown>;
type Report = (problem: string) => void;

// Names become tmux targets, branch names and directories, so keep them plain.
export const NAME = /^[a-z0-9][a-z0-9_-]*$/;

// The value becomes an argument of claude, so it must not look like another option. Full names can be long:
// "opus[1m]", "us.anthropic.claude-opus-5-6-v1:0" or an ARN.
const MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:/@[\]-]*$/;

const COLOR = /^#[0-9a-f]{6}$/i;

/** In characters. The name is for one line of the page. */
const MAX_DISPLAY_NAME = 40;
// Control characters, line separators, and characters that show nothing or change the direction of the text. Many emoji
// need U+200D, which joins their parts.
const NOT_IN_DISPLAY_NAME = /(?!\u200d)[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
// Some characters that show nothing are letters for Unicode, such as U+3164.
const SHOWS_SOMETHING = /[^\s\p{Default_Ignorable_Code_Point}]/u;

// The web UI gives a shell to everybody who can log in, so it must not listen on a public address.
const WEB_NETWORKS = new BlockList();
WEB_NETWORKS.addSubnet("127.0.0.0", 8);
WEB_NETWORKS.addAddress("::1", "ipv6");
// Tailscale uses these two.
WEB_NETWORKS.addSubnet("100.64.0.0", 10);
WEB_NETWORKS.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");

// The part of them that only this computer can reach.
const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8);
LOOPBACK.addAddress("::1", "ipv6");

// Directories in ~/.orc and in ~/.orc/memory have these names, and messages name these senders.
const RESERVED = ["domains", "logs", "memory", "personas", "global", "proposals", "orc", "user", "lead"];

export function orcHome(env: NodeJS.ProcessEnv = process.env): string {
  // Absolute, because git and tmux run in other directories.
  const home = resolve(env.ORC_HOME || join(homedir(), ".orc"));
  return isMac ? realPath(home) : home;
}

/** True if no other computer can reach the IP address. */
export function isLoopback(address: string): boolean {
  return LOOPBACK.check(address, isIPv6(address) ? "ipv6" : "ipv4");
}

/** The address of the page. */
export function webAddress(address: string, port: number): string {
  return `http://${isIPv6(address) ? `[${address}]` : address}:${port}`;
}

export function findDomain(config: Config, name: string): Domain {
  const domain = Object.hasOwn(config.domains, name) ? config.domains[name] : undefined;
  if (domain) return domain;
  if (config.scope !== undefined) {
    throw new OrcError(`this session belongs to the domain "${config.scope}" and cannot act on "${name}"`);
  }
  throw new OrcError(`unknown domain "${name}" (known domains: ${Object.keys(config.domains).join(", ")})`);
}

/**
 * Hides the other domains from a command that runs inside a session (ORC_DOMAIN is set).
 * This stops mistakes. It is not a security boundary, because an agent can change its environment.
 */
export function limitToDomain(config: Config, name: string): Config {
  const domain = findDomain(config, name);
  return { ...config, domains: { [name]: domain }, scope: name };
}

/** Where the files of the config come from. Their names are relative to the home of orc, such as "domains/web.yaml". */
export interface ConfigSource {
  /** Throws if there is no such file. */
  read: (file: string) => string;
  /** The names of the files in domains/. Throws if there is no such directory. */
  listDomains: () => string[];
  /** The name of a file in a problem. */
  label: (file: string) => string;
}

/** Reads config.yaml and domains/*.yaml. Throws one error that lists every problem. */
export function loadConfig(home: string): Config {
  const { config, problems } = parseConfig(home, {
    read: (file) => readFileSync(join(home, file), "utf8"),
    listDomains: () => readdirSync(join(home, "domains")),
    label: (file) => join(home, file),
  });
  if (problems.length > 0) {
    const hint = Object.keys(config.domains).length === 0 ? '\n(after a new installation, "orc init" writes the missing files)' : "";
    throw new OrcError(`invalid config\n${problems.map((p) => `  ${p}`).join("\n")}${hint}`);
  }
  return config;
}

/** Returns what it can read, and every problem. Only a config without a problem is complete. */
export function parseConfig(home: string, source: ConfigSource): { config: Config; problems: string[] } {
  const problems: string[] = [];
  const reportFor =
    (file: string): Report =>
    (problem) =>
      problems.push(`${source.label(file)}: ${problem}`);

  const report = reportFor("config.yaml");
  const global = readMapping(source, "config.yaml", report);
  let maxWorkers = 0;
  if (global) {
    rejectUnknownKeys(global, ["max_workers_total", "web", "worker"], report);
    maxWorkers = positiveInteger(global, "max_workers_total", report);
  }
  const web = parseWeb(global?.web, home, report);
  const worker = parseWorker(global?.worker, report);

  const domains: Record<string, Domain> = {};
  for (const name of domainFiles(source, reportFor("domains"))) {
    const file = `domains/${name}`;
    const domain = parseDomain(readMapping(source, file, reportFor(file)), name.slice(0, -".yaml".length), reportFor(file));
    if (domain) domains[domain.name] = { ...domain, worker: { ...worker, ...domain.worker } };
  }
  return { config: { home, maxWorkers, domains, allDomains: domains, web }, problems };
}

/** Without this file, the page has no login. Another file of `web.token_file` must be there. */
export function defaultTokenFile(home: string): string {
  return join(home, "web-token");
}

function parseWeb(value: unknown, home: string, report: Report): WebConfig {
  const web: WebConfig = { port: 4680, bind: ["127.0.0.1"], tokenFile: defaultTokenFile(home), sounds: {} };
  if (value === undefined) return web;
  if (!isMapping(value)) {
    report('"web" must be a mapping');
    return web;
  }
  rejectUnknownKeys(value, ["port", "bind", "token_file", "sounds"], (problem) => report(`"web": ${problem}`));
  if (value.port !== undefined) {
    web.port = positiveInteger(value, "port", (problem) => report(`"web": ${problem}`));
    if (web.port > 65_535) report('"web.port" must be at most 65535');
  }
  if (value.bind !== undefined) {
    web.bind = parseStrings(value.bind, "web.bind", "IP addresses", report);
    if (web.bind.length === 0) report('"web.bind" must have at least one address');
    for (const address of web.bind) {
      const version = isIP(address);
      if (version === 0 || !WEB_NETWORKS.check(address, version === 6 ? "ipv6" : "ipv4")) {
        report(`"web.bind": "${address}" must be a localhost or Tailscale address`);
      }
    }
  }
  if (value.token_file !== undefined) {
    const file = typeof value.token_file === "string" ? expandHome(value.token_file) : "";
    if (isAbsolute(file)) web.tokenFile = file;
    else report('"web.token_file" must be an absolute path or start with ~/');
  }
  if (value.sounds !== undefined) web.sounds = parseSounds(value.sounds, report);
  return web;
}

function parseSounds(value: unknown, report: Report): WebConfig["sounds"] {
  if (!isMapping(value)) {
    report('"web.sounds" must be a mapping');
    return {};
  }
  rejectUnknownKeys(value, SOUNDS, (problem) => report(`"web.sounds": ${problem}`));
  const files = SOUNDS.filter((sound) => value[sound] !== undefined).map((sound) => {
    return [sound, parsePath(value[sound])];
  });
  return Object.fromEntries(files);
}

function parseWorker(value: unknown, report: Report): WorkerOptions {
  if (value === undefined) return {};
  if (!isMapping(value)) {
    report('"worker" must be a mapping');
    return {};
  }
  rejectUnknownKeys(value, ["model", "effort"], (problem) => report(`"worker": ${problem}`));
  return checkWorkerOptions(value, (key, problem) => report(`"worker.${key}" ${problem}`));
}

/** Checks values from a config file or the command line. The result has only the keys that are set. */
export function checkWorkerOptions({ model, effort }: Mapping, report: (key: string, problem: string) => void): WorkerOptions {
  const options: WorkerOptions = {};
  if (typeof model === "string" && MODEL.test(model)) options.model = model;
  else if (model !== undefined) report("model", 'must be the name of a model, such as "opus"');
  const level = EFFORTS.find((known) => known === effort);
  if (level) options.effort = level;
  else if (effort !== undefined) report("effort", `must be one of ${EFFORTS.join(", ")}`);
  return options;
}

function domainFiles(source: ConfigSource, report: Report): string[] {
  let files: string[];
  try {
    files = source.listDomains();
  } catch (error) {
    report(describeReadError(error));
    return [];
  }
  const yaml = files.filter((file) => file.endsWith(".yaml")).sort();
  if (yaml.length === 0) report("no domain files (expected <domain>.yaml)");
  return yaml;
}

function parseDomain(data: Mapping | undefined, expectedName: string, report: Report): Domain | undefined {
  if (!data) return undefined;
  rejectUnknownKeys(data, ["name", "display_name", "repos", "copy", "max_workers", "checks", "permissions", "notify", "worker", "avatar", "avatar_color"], report);

  if (data.name === undefined) report('missing required key "name"');
  else if (data.name !== expectedName) report(`"name" must match the file name ("${expectedName}")`);
  if (!NAME.test(expectedName)) report(`domain name "${expectedName}" must match ${NAME.source}`);
  if (RESERVED.includes(expectedName)) report(`domain name "${expectedName}" is reserved`);

  const repos = parseRepos(data.repos, report);
  const displayName = data.display_name === undefined ? undefined : parseDisplayName(data.display_name, report);
  return {
    name: expectedName,
    ...(displayName !== undefined && displayName !== expectedName && { displayName }),
    repos,
    copy: parseCopy(data.copy, repos, report),
    maxWorkers: positiveInteger(data, "max_workers", report),
    checks: parseStrings(data.checks, "checks", "shell commands", report),
    allow: parsePermissions(data.permissions, report),
    slack: parseNotify(data.notify, report),
    worker: parseWorker(data.worker, report),
    ...(data.avatar !== undefined && { avatar: parsePath(data.avatar) }),
    ...(data.avatar_color !== undefined && { avatarColor: parseColor(data.avatar_color, report) }),
  };
}

/** Removes the spaces at the start and the end. */
function parseDisplayName(value: unknown, report: Report): string | undefined {
  const problem = (text: string) => report(`"display_name" ${text}`);
  if (value === null) problem("is empty. Delete the line to show the name of the domain");
  else if (typeof value !== "string") problem('must be a text. Put it in quotes, such as "2026"');
  else {
    // Before the spaces go away, because a line break at the end is one of them.
    const [wrong] = NOT_IN_DISPLAY_NAME.exec(value) ?? [];
    const name = value.trim();
    const { length } = [...name];
    if (wrong !== undefined) problem(`must be one line without hidden characters, but it has ${wrong === "\t" ? "a tab" : visible(wrong)}`);
    else if (!SHOWS_SOMETHING.test(name)) problem("is empty. Delete the line to show the name of the domain");
    else if (length > MAX_DISPLAY_NAME) problem(`must have at most ${MAX_DISPLAY_NAME} characters, but it has ${length}`);
    else return name;
  }
  return undefined;
}

function parseRepos(value: unknown, report: Report): Record<string, string> {
  if (value === undefined) {
    report('missing required key "repos"');
    return {};
  }
  if (!isMapping(value) || Object.keys(value).length === 0) {
    report('"repos" must map at least one repo name to a path');
    return {};
  }
  const repos: Record<string, string> = {};
  for (const [name, path] of Object.entries(value)) {
    if (!NAME.test(name)) report(`repo name "${name}" must match ${NAME.source}`);
    const expanded = typeof path === "string" ? expandHome(path) : "";
    if (isAbsolute(expanded)) repos[name] = isMac ? realPath(expanded) : expanded;
    else report(`"repos.${name}" must be an absolute path or start with ~/`);
  }
  return repos;
}

/** For a file that only the page needs, or the name of a picture of orc. A wrong value becomes an empty path, and `orc web` reports it. */
function parsePath(value: unknown): string {
  return typeof value === "string" ? expandHome(value) : "";
}

function parseColor(value: unknown, report: Report): string | undefined {
  if (typeof value === "string" && COLOR.test(value)) return value;
  if (value === null) report('"avatar_color" is empty. Put the color in quotes, such as "#b4893b", because YAML reads a # without quotes as a comment');
  else report('"avatar_color" must be # and six hex digits in quotes, such as "#b4893b"');
  return undefined;
}

function expandHome(path: string): string {
  return path.replace(/^~(?=\/)/, homedir());
}

function parseCopy(value: unknown, repos: Record<string, string>, report: Report): Record<string, string[]> {
  if (value === undefined) return {};
  if (!isMapping(value)) {
    report('"copy" must map a repo name to a list of files');
    return {};
  }
  const copy: Record<string, string[]> = {};
  for (const [repo, files] of Object.entries(value)) {
    if (!Object.hasOwn(repos, repo)) report(`"copy.${repo}" is not in "repos"`);
    copy[repo] = parseStrings(files, `copy.${repo}`, "files", report);
    for (const file of copy[repo]) {
      if (isAbsolute(file) || file.split("/").includes("..")) report(`"copy.${repo}": "${file}" must be a path in the repo`);
    }
  }
  return copy;
}

function parseStrings(value: unknown, key: string, content: string, report: Report): string[] {
  if (value === undefined) return [];
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) return value;
  report(`"${key}" must be a list of ${content}`);
  return [];
}

function parsePermissions(value: unknown, report: Report): string[] {
  if (value === undefined) return [];
  if (isMapping(value) && Object.keys(value).join() === "allow") {
    return parseStrings(value.allow, "permissions.allow", "Claude Code permission rules", report);
  }
  report('"permissions" must have one key, "allow"');
  return [];
}

function parseNotify(value: unknown, report: Report): SlackTarget | undefined {
  if (value === undefined) return undefined;
  const { slack_channel: channel, slack_token_env: tokenEnv, ...others } = isMapping(value) ? value : {};
  const valid = typeof channel === "string" && typeof tokenEnv === "string" && Object.keys(others).length === 0;
  // The pattern also rejects a token that somebody wrote here by mistake.
  if (valid && /^[CGDU][A-Z0-9]+$/.test(channel) && /^[A-Z_][A-Z0-9_]*$/.test(tokenEnv)) return { channel, tokenEnv };
  report('"notify" must have "slack_channel" (an ID such as C012AB3CD) and "slack_token_env" (the name of a variable)');
  return undefined;
}

function positiveInteger(data: Mapping, key: string, report: Report): number {
  const value = data[key];
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  report(value === undefined ? `missing required key "${key}"` : `"${key}" must be a positive integer`);
  return 0;
}

// A silent typo is worse than a strict loader, so an unknown key is an error.
function rejectUnknownKeys(data: Mapping, known: string[], report: Report): void {
  for (const key of Object.keys(data)) {
    if (!known.includes(key)) report(`unknown key "${key}" (known keys: ${known.join(", ")})`);
  }
}

function readMapping(source: ConfigSource, file: string, report: Report): Mapping | undefined {
  let text: string;
  try {
    text = source.read(file);
  } catch (error) {
    report(describeReadError(error));
    return undefined;
  }
  const document = parseDocument(text);
  const syntaxError = document.errors[0];
  if (syntaxError) {
    // The first line ends with ":" and the later lines repeat the source text.
    report(`YAML syntax error: ${syntaxError.message.split("\n")[0]?.replace(/:$/, "")}`);
    return undefined;
  }
  const data: unknown = document.toJS();
  if (isMapping(data)) return data;
  report("must be a YAML mapping");
  return undefined;
}

function isMapping(value: unknown): value is Mapping {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describeReadError(error: unknown): string {
  const { code, message } = error as NodeJS.ErrnoException;
  return code === "ENOENT" ? "not found" : message;
}
