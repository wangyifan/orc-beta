import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Context } from "./commands.ts";
import { findDomain, NAME } from "./config.ts";
import { warnWithoutDaemon } from "./daemon-status.ts";
import { OrcError, UsageError } from "./errors.ts";
import { parseFrontMatter } from "./frontmatter.ts";
import { hasLead, putMessage } from "./mailbox.ts";
import { GLOBAL, INDEX, memoryDirectory, PROPOSALS } from "./memory.ts";
import { formatTable } from "./sessions.ts";
import { LEAD } from "./state.ts";

interface Fact {
  name: string;
  description: string;
  text: string;
}

/** orc propose <file> */
export async function runPropose(args: string[], { config, env, print }: Context): Promise<void> {
  const { positionals } = parseArgs({ args, allowPositionals: true });
  const [file, ...rest] = positionals;
  if (file === undefined || rest.length > 0) throw new UsageError("expected one <file>");
  if (config.scope !== undefined && env.ORC_SESSION !== LEAD) throw new OrcError("only a lead can propose a global memory");
  const fact = readFact(file);
  const id = `${config.scope ?? "user"}-${fact.name}`;
  const target = proposalFile(config.home, id);
  mkdirSync(join(memoryDirectory(config.home), PROPOSALS), { recursive: true });
  const verb = existsSync(target) ? "replaced" : "added";
  writeFileSync(target, fact.text);
  print(`${verb} proposal ${id} (the user reviews it with "orc proposals")`);
}

/** orc proposals ls | approve <id> | reject <id> */
export async function runProposals(args: string[], { config, print }: Context): Promise<void> {
  const { positionals } = parseArgs({ args, allowPositionals: true });
  const [action, id, ...rest] = positionals;
  const memory = memoryDirectory(config.home);
  if (action === "ls" && id === undefined) {
    const rows = readProposals(config.home).map((proposal) => [proposal.id, proposal.description]);
    if (rows.length === 0) return print("no proposals");
    for (const line of formatTable([["ID", "DESCRIPTION"], ...rows])) print(line);
    return print(`\nfiles: ${join(memory, PROPOSALS)}`);
  }
  if ((action !== "approve" && action !== "reject") || id === undefined || rest.length > 0) {
    throw new UsageError("expected ls, approve <id> or reject <id>");
  }
  if (config.scope !== undefined) throw new OrcError(`only the user can ${action} a proposal`);
  if (!listProposals(config.home).includes(id)) throw new OrcError(`no proposal "${id}" (run "orc proposals ls")`);
  const file = proposalFile(config.home, id);
  if (action === "approve") {
    const fact = readFact(file);
    addFact(join(memory, GLOBAL), fact);
    print(`approved ${id} as ${GLOBAL}/${fact.name}.md (each session sees it after its next start)`);
  } else {
    print(`rejected ${id}`);
  }
  rmSync(file);
}

const COMPACT = `Compact the memory of your domain:
1. Read each fact file in the directory of your domain.
2. Merge the facts that say the same thing. Delete a fact that is wrong, out of date, or easy to find in the repo.
3. Check that MEMORY.md has one line for each file, and no other line.
Then report one line: the number of facts before and after.`;

/** orc compact [<domain>], for a weekly cron job */
export async function runCompact(args: string[], context: Context): Promise<void> {
  const { config, print } = context;
  const { positionals } = parseArgs({ args, allowPositionals: true });
  if (positionals.length > 1) throw new UsageError("expected at most one <domain>");
  const wanted = positionals[0] === undefined ? Object.keys(config.domains) : [findDomain(config, positionals[0]).name];
  const domains = wanted.filter((domain) => hasLead(config.home, domain));
  if (domains.length === 0) throw new OrcError("no lead runs");
  for (const domain of domains) {
    putMessage(config.home, domain, LEAD, { from: "orc", subject: "compact your memory", body: COMPACT });
    print(`asked ${domain}/${LEAD} to compact its memory`);
  }
  await warnWithoutDaemon(context);
}

function proposalFile(home: string, id: string): string {
  return join(memoryDirectory(home), PROPOSALS, `${id}.md`);
}

export function readProposals(home: string): (Fact & { id: string })[] {
  return listProposals(home).map((id) => ({ id, ...readFact(proposalFile(home, id)) }));
}

/** Returns the ids of the proposals. */
export function listProposals(home: string): string[] {
  const directory = join(memoryDirectory(home), PROPOSALS);
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter((file) => file.endsWith(".md")).map((file) => file.slice(0, -".md".length)).sort();
}

function readFact(file: string): Fact {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    throw new OrcError(`cannot read the fact: ${(error as Error).message}`);
  }
  const { data, body } = parseFrontMatter(text) ?? { data: {}, body: "" };
  const { name, description, updated } = data;
  const problems = [
    ...(typeof name === "string" && NAME.test(name) ? [] : [`"name" must match ${NAME.source}`]),
    ...(typeof description === "string" && /^[^\n]+$/.test(description.trim()) ? [] : ['"description" must be one line of text']),
    ...(typeof updated === "string" && /^\d{4}-\d\d-\d\d$/.test(updated) ? [] : ['"updated" must be a date such as 2027-01-31']),
    ...(body.trim() ? [] : ["the text below the front matter is missing"]),
  ];
  if (problems.length > 0) throw new OrcError(`${file} is not a fact file\n${problems.map((p) => `  ${p}`).join("\n")}`);
  return { name: String(name), description: String(description).trim(), text };
}

/** Writes the fact and its index line. A fact with the same name is replaced. */
function addFact(directory: string, { name, description, text }: Fact): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, `${name}.md`), text);
  const index = join(directory, INDEX);
  const link = `- [${name}](${name}.md)`;
  const lines = existsSync(index) ? readFileSync(index, "utf8").trimEnd().split("\n") : [];
  const others = lines.filter((line) => line !== "" && !line.startsWith(link));
  writeFileSync(index, `${[...others, `${link}: ${description}`].join("\n")}\n`);
}
