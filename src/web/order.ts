import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Config, findDomain } from "../config.ts";
import { OrcError } from "../errors.ts";
import { replaceFile } from "../files.ts";

/** Has the names of the domains in the order that the user gave to their leads on the page. No domain can have a name with a dot. */
export function orderFile(home: string): string {
  return join(home, "lead-order.json");
}

/** Never throws, because the page also works without an order: a file that is missing or broken has no names. */
export function readOrder(home: string): string[] {
  try {
    const names: unknown = JSON.parse(readFileSync(orderFile(home), "utf8"));
    return Array.isArray(names) ? names.filter((name) => typeof name === "string") : [];
  } catch {
    return [];
  }
}

export function saveOrder(config: Config, names: string[]): void {
  if (names.length === 0) throw new OrcError("the order has no domain");
  for (const name of names) findDomain(config, name);
  if (new Set(names).size < names.length) throw new OrcError("the order has a domain two times");
  replaceFile(orderFile(config.home), `${JSON.stringify(names)}\n`);
}
