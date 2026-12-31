import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DOMAIN, type Config, type Domain, findDomain, parseConfig, type WebConfig } from "./config.ts";
import { type Draft, sourceOf, type Texts } from "./draft.ts";
import { OrcError } from "./errors.ts";
import { isMac } from "./macos.ts";
import { CHECKOUT } from "./init.ts";
import { memoryHeading } from "./memory.ts";
import { configSection, type Overlay, parseOverlay, readOverlay } from "./persona.ts";
import { sessionPermissions } from "./settings.ts";
import { LEAD, readStates, sessionFiles } from "./state.ts";
import { leadTranscripts } from "./transcript.ts";
import type { ConfigEffects } from "./web/api.ts";
import { readToken } from "./web/auth.ts";

/**
 * What a change of the config needs to work. Nothing here knows the keys of the config: a lead reads its persona and its
 * permissions only at its start, so orc compares these two. All other keys are read again at each use, except the ones of
 * `orc web`.
 */

/**
 * True if the lead of the domain runs with another persona or other permissions than it would get at a start now. The
 * files from its start tell it. The memory index does not count, because it changes all the time. The text of the role
 * does not count either, because it belongs to orc and not to the config.
 */
export function hasOldConfig(config: Config, domain: string): boolean {
  let overlay: Overlay | undefined;
  try {
    overlay = readOverlay(config.home, domain);
  } catch (error) {
    if (!(error instanceof OrcError)) throw error;
    // The user has broken the persona by hand. A restart refuses, and says why.
    return isActive(config.home, domain);
  }
  return isOutdated(config, findDomain({ ...config, domains: config.allDomains }, domain), overlay);
}

/** Returns what the user has to do after the approval of a draft. `after` is the config of the draft, without a problem. */
export function findEffects(home: string, { base, files }: Draft, after: Config): ConfigEffects {
  const { config: before } = parseConfig(home, sourceOf(base));
  const restart = Object.values(after.domains).filter((domain) => {
    const old = before.domains[domain.name];
    // A lead can run with an old config because of another change. This draft does not have to say it.
    const changed = old !== undefined && partOfLead(before, old, overlayOf(base, old)) !== partOfLead(after, domain, overlayOf(files, domain));
    return changed && isOutdated(after, domain, overlayOf(files, domain));
  });
  return {
    restartLeads: restart.map(({ name }) => name),
    startLeads: Object.keys(after.domains).filter((name) => !Object.hasOwn(before.domains, name)),
    ...(partOfWeb(before.web) !== partOfWeb(after.web) && { restartWeb: restartWeb(after) }),
  };
}

/**
 * Returns what the user still has to do so that the live config works, also after a change by hand. `started` is the config
 * from the start of `orc web`. It starts no process, because the page asks each second.
 */
export function findOpenEffects(config: Config, env: NodeJS.ProcessEnv, started: WebConfig): ConfigEffects {
  const names = Object.keys(config.domains);
  return {
    restartLeads: names.filter((name) => hasOldConfig(config, name)),
    startLeads: names.filter((name) => name !== CONFIG_DOMAIN && isNew(config.home, env, name)),
    ...(partOfWeb(started) !== partOfWeb(config.web) && { restartWeb: restartWeb(config) }),
  };
}

/** True if nobody has ever started the lead. One that the user has stopped is not new. */
function isNew(home: string, env: NodeJS.ProcessEnv, domain: string): boolean {
  if (existsSync(sessionFiles(home, domain, LEAD).starts) || readStates(home, domain).has(LEAD)) return false;
  // A lead from before orc had the file above.
  return leadTranscripts(env, join(home, domain), 0).length === 0;
}

const RESTART_WEB = isMac ? "launchctl kickstart -k gui/$(id -u)/orc-web" : "systemctl --user restart orc-web";

/** With an address for other computers and without a token, a page that restarts would not come back. */
function restartWeb({ web, home }: Config): string {
  try {
    readToken(web, home);
    return RESTART_WEB;
  } catch {
    // It asks for the password and then restarts the page.
    return `make -C '${CHECKOUT}' web-token`;
  }
}

/** `orc web` reads these one time, at its start. It reads the sounds at each request. */
function partOfWeb({ port, bind, tokenFile }: WebConfig): string {
  return JSON.stringify([port, bind, tokenFile]);
}

function partOfLead(config: Config, domain: Domain, overlay: Overlay | undefined): string {
  return JSON.stringify([configSection(domain, "lead", overlay), allowedFor(config, domain)]);
}

/** Not the denials: they come from orc and the names of all domains, and a new domain would then need a restart of each lead. */
function allowedFor(config: Config, domain: Domain): string[] {
  return sessionPermissions(config, domain, LEAD, "lead").allow;
}

function overlayOf(files: Texts, { name }: Domain): Overlay | undefined {
  return parseOverlay(files.get(`personas/${name}.md`) ?? "");
}

function isOutdated(config: Config, domain: Domain, overlay: Overlay | undefined): boolean {
  if (!isActive(config.home, domain.name)) return false;
  const files = sessionFiles(config.home, domain.name, LEAD);
  let persona: string;
  let allow: unknown;
  try {
    persona = readFileSync(files.persona, "utf8");
    ({ allow } = JSON.parse(readFileSync(files.settings, "utf8")).permissions);
  } catch {
    // The lead starts now, and orc still writes them.
    return false;
  }
  const section = `\n\n${configSection(domain, "lead", overlay)}\n\n${memoryHeading(config.home)}\n`;
  return !persona.includes(section) || JSON.stringify(allow) !== JSON.stringify(allowedFor(config, domain));
}

/** A lead that has stopped gets the present config at its next start. */
function isActive(home: string, domain: string): boolean {
  const state = readStates(home, domain).get(LEAD);
  return state !== undefined && state.status !== "exited";
}
