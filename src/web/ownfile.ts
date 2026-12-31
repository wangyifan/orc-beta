import { readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";

/** The limit for a file of the user that the config names. */
export const MAX_OWN_FILE_BYTES = 1024 * 1024;

/** Reads a file that the config names. The error says what is wrong with it. */
export function readOwnFile(path: string): Buffer {
  if (!isAbsolute(path)) throw new Error("must be an absolute path or start with ~/");
  try {
    const stats = statSync(path);
    // A read of a pipe would wait without an end.
    if (!stats.isFile()) throw new Error(`${path} is not a file`);
    if (stats.size > MAX_OWN_FILE_BYTES) throw new Error(`${path} is larger than ${MAX_OWN_FILE_BYTES / 1024 / 1024} MB`);
    return readFileSync(path);
  } catch (error) {
    throw (error as NodeJS.ErrnoException).code === "ENOENT" ? new Error(`${path} does not exist`) : error;
  }
}
