import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import type { EarlyContext } from "./commands.ts";
import { CONFIG_DOMAIN, defaultTokenFile, isLoopback, parseConfig, webAddress } from "./config.ts";
import { OrcError, UsageError } from "./errors.ts";
import { createFile } from "./files.ts";

/** The directory that this orc runs from. */
export const CHECKOUT = resolve(fileURLToPath(new URL("..", import.meta.url)));

const CONFIG = `# Limit for workers across all domains. More workers wait in the queue.
max_workers_total: 4
`;

/**
 * orc init: writes what a new installation needs, each file only if it is missing. It needs no config, because without a
 * domain, or with a wrong file, no other command works. The page of a new installation has no login.
 */
export async function runInit(args: string[], { home, env, print }: EarlyContext): Promise<void> {
  if (args.length > 0) throw new UsageError("expected no arguments");
  // An agent that writes the live config would get around the approval of the user.
  if (env.ORC_DOMAIN) throw new OrcError("only the user can write the first files of the config");

  // Only for the address of the page and its login. Problems do not matter here: "orc config check" lists them.
  const source = { read: (file: string) => readFileSync(join(home, file), "utf8"), listDomains: () => [], label: (file: string) => file };
  const { web } = parseConfig(home, source).config;
  const write = (file: string, text: string) => {
    const path = join(home, file);
    try {
      mkdirSync(dirname(path), { recursive: true });
      print(`${createFile(path, text) ? "wrote      " : "was there  "}  ${path}`);
    } catch (error) {
      throw new OrcError(`cannot write ${path}: ${(error as Error).message}`);
    }
  };
  write("config.yaml", CONFIG);
  write(`domains/${CONFIG_DOMAIN}.yaml`, domainText());

  const hasToken = existsSync(web.tokenFile);
  const needsToken = web.tokenFile !== defaultTokenFile(home) || !web.bind.every(isLoopback);
  print("next:");
  print("  orc config check");
  if (!hasToken && needsToken) print("  make web-token    (the page needs a login with this config.yaml)");
  print('  orc service install    (or run "orc daemon" and "orc web" in two terminals)');
  print(`  orc lead start ${CONFIG_DOMAIN}`);
  print(`  open ${webAddress(web.bind[0] ?? "127.0.0.1", web.port)}${hasToken ? `    (the token for the login is in ${web.tokenFile})` : ""}`);
  print('  write to this lead there, for example: "Add a lead for ~/projects/shop"');
  if (!hasToken && !needsToken) {
    print("The page has no login: each program and each user of this computer can control your agents there.");
    print('"make web-token" in the directory of orc adds a login. The page needs it for a phone or another computer.');
  }
}

function domainText(): string {
  return `# This lead writes the config, the domains and the personas for you. You approve each change. Its name is fixed.
name: ${CONFIG_DOMAIN}
# What the page shows instead of the name. Commands need the name.
display_name: orc-assistant
# The directory of orc, because the lead reads its docs.
repos:
  orc: ${stringify(CHECKOUT, { lineWidth: 0 }).trim()}
max_workers: 1
`;
}
