import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DOMAIN, type Config, parseConfig } from "./config.ts";
import { type Draft, MESSAGE, namesIn, sourceOf, type Texts } from "./draft.ts";
import { findRepoProblem } from "./git.ts";
import { OVERLAY_FORMAT, parseOverlay } from "./persona.ts";
import { LEAD, readStates } from "./state.ts";

export interface Checked {
  /** Only complete if there is no problem. */
  config: Config;
  problems: string[];
}

/**
 * Finds every problem of these files: all that stops `orc`, and what the loader leaves to a later command, such as a wrong
 * persona or repo. The names in the problems are relative to the home of orc.
 */
export async function checkFiles(home: string, files: Texts): Promise<Checked> {
  const { config, problems } = parseConfig(home, sourceOf(files));
  const domains = namesIn(files, "domains").map((file) => file.slice(0, -".yaml".length));
  for (const file of namesIn(files, "personas")) {
    const name = `personas/${file}`;
    if (!parseOverlay(files.get(name) ?? "")) problems.push(`${name}: ${OVERLAY_FORMAT}`);
    if (!domains.includes(file.slice(0, -".md".length))) problems.push(`${name}: there is no domain with this name`);
  }
  const repos = Object.values(config.domains).flatMap((domain) =>
    Object.entries(domain.repos).map(async ([name, path]) => {
      // The lead of CONFIG_DOMAIN only reads the docs of orc there and starts no worker. An unpacked archive has no .git.
      const problem = !existsSync(path) ? "does not exist" : domain.name === CONFIG_DOMAIN ? undefined : await findRepoProblem(path);
      return problem === undefined ? [] : [`domains/${domain.name}.yaml: "repos.${name}": ${path} ${problem}`];
    }),
  );
  return { config, problems: [...problems, ...(await Promise.all(repos)).flat()] };
}

/** Finds also what only a draft can have: a file that does not belong there, no message, or the removal of a domain in use. */
export async function checkDraft(home: string, { files, base, message, changes, others }: Draft): Promise<Checked> {
  const { config, problems } = await checkFiles(home, files);
  const more = others.map((name) => `${name}: is not a part of the config (only config.yaml, domains/<domain>.yaml and personas/<domain>.md are)`);
  if (changes.length > 0 && message === "") more.push(`${MESSAGE}: is missing or empty (write one line that says what changes and why)`);
  // A control character could hide a part of the text in a terminal.
  if (/\p{Cc}/u.test(message)) more.push(`${MESSAGE}: must have only one line of text`);
  for (const file of namesIn(base, "domains")) {
    if (files.has(`domains/${file}`)) continue;
    const use = findUse(home, file.slice(0, -".yaml".length));
    if (use !== undefined) more.push(`domains/${file}: cannot be removed, because the domain still has ${use}`);
  }
  return { config, problems: [...problems, ...more] };
}

/** Without its domain file, orc could not stop these any more. */
function findUse(home: string, domain: string): string | undefined {
  const names = [...readStates(home, domain).keys()];
  const workers = names.filter((name) => name !== LEAD);
  const worktrees = join(home, domain, "worktrees");
  const left = (existsSync(worktrees) ? readdirSync(worktrees) : []).filter((name) => !workers.includes(name));
  const uses = [
    ...(names.includes(LEAD) ? [`a lead ("orc lead stop ${domain}")`] : []),
    ...workers.map((name) => `the worker ${name} ("orc rm ${domain}/${name}")`),
    ...left.map((name) => `the directory ${join(worktrees, name)}`),
  ];
  return uses.length > 0 ? uses.join(", ") : undefined;
}
