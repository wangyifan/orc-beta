import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { MAX_POST, MAX_POSTS } from "./board.ts";
import type { Context } from "./commands.ts";
import { CONFIG_DOMAIN, type Domain, findDomain } from "./config.ts";
import { OrcError, UsageError } from "./errors.ts";
import { parseFrontMatter } from "./frontmatter.ts";
import { memorySection } from "./memory.ts";
import type { Role } from "./state.ts";

const BASES = fileURLToPath(new URL("../personas/", import.meta.url));

/** The part of a persona that the user owns: ~/.orc/personas/<domain>.md. */
export interface Overlay {
  goal: string;
  body: string;
}

/** orc persona show <domain> [--worker] */
export async function runPersona(args: string[], { config, print }: Context): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { worker: { type: "boolean", default: false } },
  });
  const [action, domain, ...rest] = positionals;
  if (action !== "show" || domain === undefined || rest.length > 0) throw new UsageError("expected show <domain>");
  print(composePersona(config.home, findDomain(config, domain), values.worker ? "worker" : "lead").trimEnd());
}

/** Builds the text that a session gets in its system prompt: base, domain, overlay, memory index. */
export function composePersona(home: string, domain: Domain, role: Role, board?: BoardMember): string {
  const base = readFileSync(join(BASES, `base-${role}.md`), "utf8");
  // This text describes the commands of orc, so it is here and not in the home of orc.
  const special = domain.name === CONFIG_DOMAIN && role === "lead" ? readFileSync(join(BASES, `${CONFIG_DOMAIN}.md`), "utf8") : undefined;
  return `${joinParts([base, special, board && boardSection(board), configSection(domain, role, readOverlay(home, domain.name)), memorySection(home, domain.name)])}\n`;
}

/** The board of a worker, and the other workers that are on it at its start. */
export interface BoardMember {
  board: string;
  others: string[];
}

function boardSection({ board, others }: BoardMember): string {
  const values: Record<string, string> = { board, others: others.length > 0 ? others.join(", ") : "nobody yet", maxPost: String(MAX_POST), maxPosts: String(MAX_POSTS) };
  return readFileSync(join(BASES, "worker-board.md"), "utf8").replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);
}

/** The part of the text that comes from the domain file and the overlay. */
export function configSection(domain: Domain, role: Role, overlay: Overlay | undefined): string {
  return joinParts([domainSection(domain, role, overlay?.goal), overlay?.body]);
}

function joinParts(parts: (string | undefined)[]): string {
  return parts.flatMap((part) => part?.trim() || []).join("\n\n");
}

// The repos and checks come from the domain file, so that they have one source.
function domainSection(domain: Domain, role: Role, goal: string | undefined): string {
  const list = (items: string[]) => (items.length > 0 ? items.map((item) => `\n- ${item}`).join("") : " none");
  const lines = [
    ...(goal ? [`Goal: ${goal}`] : []),
    `Repos (main checkouts):${list(Object.entries(domain.repos).map(([name, path]) => `${name}: ${path}`))}`,
    ...copiedFiles(domain),
    `Checks before each commit, in the worktree:${list(domain.checks.map((check) => `\`${check}\``))}`,
    ...(role === "lead" ? [`Workers at the same time: at most ${domain.maxWorkers}`] : []),
  ];
  return `# Domain: ${domain.name}\n\n${lines.join("\n\n")}`;
}

function copiedFiles({ copy }: Domain): string[] {
  const files = Object.entries(copy).flatMap(([repo, names]) => names.map((name) => `\n- ${repo}: ${name}`));
  return files.length > 0 ? [`Files that orc copies from the main checkout into a worktree:${files.join("")}`] : [];
}

/** A domain can have no overlay. */
export function readOverlay(home: string, domain: string): Overlay | undefined {
  const path = join(home, "personas", `${domain}.md`);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new OrcError(`cannot read the persona: ${(error as Error).message}`);
  }
  const overlay = parseOverlay(text);
  if (!overlay) throw new OrcError(`${path}: ${OVERLAY_FORMAT}`);
  return overlay;
}

export const OVERLAY_FORMAT = 'must start with "---", "goal: <text>" and "---", and no other key (repos and checks are in the domain file)';

/** Returns undefined for a text with another format. */
export function parseOverlay(text: string): Overlay | undefined {
  const { data, body } = parseFrontMatter(text) ?? { data: {}, body: "" };
  const { goal, ...others } = data;
  return typeof goal === "string" && Object.keys(others).length === 0 ? { goal, body } : undefined;
}
