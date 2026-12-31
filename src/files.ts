import { linkSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Several processes read and write the files of orc. The rename keeps a reader from half a file. A new file gets the mode. */
export function replaceFile(file: string, content: string | Uint8Array, mode?: number): void {
  // The names of temporary files start with a dot and end with ".tmp", so no reader takes them for data.
  const temporary = join(dirname(file), `.${basename(file)}.${process.pid}.tmp`);
  mkdirSync(dirname(file), { recursive: true });
  // A temporary file from before would keep its own mode.
  if (mode !== undefined) rmSync(temporary, { force: true });
  writeFileSync(temporary, content, { mode });
  renameSync(temporary, file);
}

/**
 * Writes a new file. Returns false if something has this name already, also an empty file or a link to nothing. The file
 * is complete from its first moment, because each `orc` command reads the config.
 */
export function createFile(file: string, content: string, mode?: number): boolean {
  const temporary = join(dirname(file), `.${basename(file)}.${process.pid}.tmp`);
  rmSync(temporary, { force: true });
  try {
    writeFileSync(temporary, content, { mode, flag: "wx" });
    // Unlike a rename, a link never replaces a file.
    linkSync(temporary, file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Moves a log that is too large to "<file>.1", over the older one. The writers open the file again for each line. */
export function rotateLog(file: string, maxBytes: number): void {
  const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  if (size > maxBytes) renameSync(file, `${file}.1`);
}
