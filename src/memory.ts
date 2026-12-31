import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import type { Role } from "./state.ts";

/** Everybody reads the global scope. Facts get there only through proposals, which the user reviews. */
export const GLOBAL = "global";
export const PROPOSALS = "proposals";

export const INDEX = "MEMORY.md";

export function memoryDirectory(home: string): string {
  return join(home, "memory");
}

/** Returns the indexes that a session of the domain gets at its start. The facts stay in their files. */
export function memorySection(home: string, domain: string): string {
  const indexes = [GLOBAL, domain].map((scope) => `## ${scope}/${INDEX}\n\n${readIndex(join(memoryDirectory(home), scope, INDEX))}`);
  return [memoryHeading(home), ...indexes].join("\n\n");
}

/** The start of the section, before the indexes, which change all the time. */
export function memoryHeading(home: string): string {
  return `# Memory\n\nDirectory: ${memoryDirectory(home)}`;
}

/**
 * Permission rules that make the lead the only writer of the memory of its domain.
 * Claude Code applies them to its file tools and to the file commands that it recognizes in Bash.
 * They do not stop a script that opens the files itself.
 */
export function memoryRules(config: Config, domain: string, role: Role): { allow: string[]; deny: string[] } {
  // Two slashes at the start mean an absolute path. An Edit rule covers all tools that write.
  const rule = (tool: "Read" | "Edit", scope: string) => `${tool}(/${join(memoryDirectory(config.home), scope)}/**)`;
  const read = [rule("Read", GLOBAL), rule("Read", domain)];
  if (role === "worker") return { allow: read, deny: [`Edit(/${memoryDirectory(config.home)}/**)`] };
  const others = Object.keys(config.allDomains).filter((name) => name !== domain);
  return {
    allow: [...read, rule("Read", PROPOSALS), rule("Edit", domain)],
    // `orc propose` writes the proposals, after a check of the file.
    deny: [GLOBAL, PROPOSALS, ...others].map((scope) => rule("Edit", scope)),
  };
}

function readIndex(path: string): string {
  try {
    return readFileSync(path, "utf8").trim() || "(empty)";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "(empty)";
    throw error;
  }
}
