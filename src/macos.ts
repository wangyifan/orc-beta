import { closeSync, constants, copyFileSync, mkdirSync, openSync, realpathSync, statSync, truncateSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { OrcError } from "./errors.ts";
import { runProcess } from "./process.ts";

/**
 * What macOS needs in place of a feature of Linux. This file and `launchd.ts` have all of it. Only a caller with
 * `isMac` uses it, so nothing here runs on Linux, except in the unit tests.
 */
export const isMac = process.platform === "darwin";

// From <fcntl.h> of macOS. Node has no names for these two, and passes the number on to open(2).
export const O_SHLOCK = 0x10;
export const O_EXLOCK = 0x20;

/** `isFileLocked` of another process holds the file for some microseconds. So a lock is taken only if each try fails. */
const TRIES = 3;
const TRY_MS = 5;

const MAX_LOG_BYTES = 1024 * 1024;

/** Tests pass a fake kernel. */
export interface LockFiles {
  openSync: (file: string, flags: number, mode?: number) => number;
  closeSync: (fd: number) => void;
}
const FILES: LockFiles = { openSync, closeSync };

/**
 * The locks of `lock.ts`. macOS has no abstract sockets, but open(2) can take a lock on the file in the same step.
 * The kernel gives it to one open file only, and releases it when that file is closed, also after a `kill -9`.
 * No child gets the file, because Node opens it with O_CLOEXEC. The lock belongs to the file and not to its path,
 * so nobody may delete a lock file: the next process would lock a new one.
 */
export async function tryFileLock(home: string, name: string, files = FILES): Promise<(() => Promise<void>) | undefined> {
  const file = lockFile(home, name);
  makeDirectory(dirname(file));
  for (let i = 1; ; i++) {
    const fd = openLocked(files, file, O_EXLOCK | constants.O_CREAT);
    if (fd !== undefined) {
      // A file system that ignores the flag would give the lock to everybody.
      const second = openLocked(files, file, O_EXLOCK);
      if (second === undefined) return async () => files.closeSync(fd);
      files.closeSync(second);
      files.closeSync(fd);
      throw new OrcError(`cannot lock ${file}: its file system has no locks (put ORC_HOME on a disk of this Mac)`);
    }
    if (i === TRIES) return undefined;
    await sleep(TRY_MS);
  }
}

export function isFileLocked(home: string, name: string, files = FILES): boolean {
  try {
    const fd = openLocked(files, lockFile(home, name), O_SHLOCK);
    if (fd === undefined) return true;
    files.closeSync(fd);
    return false;
  } catch (error) {
    // Nobody has used this lock yet.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Returns undefined if somebody has the lock. O_NONBLOCK makes open(2) fail then, and not wait. */
function openLocked(files: LockFiles, file: string, flags: number): number | undefined {
  try {
    return files.openSync(file, constants.O_RDWR | constants.O_NONBLOCK | flags, 0o600);
  } catch (error) {
    // The same number as EWOULDBLOCK, which the manual names.
    if ((error as NodeJS.ErrnoException).code === "EAGAIN") return undefined;
    throw error;
  }
}

/** Not "recursive": a lock on Linux creates nothing, so a wrong ORC_HOME must stay an error here too. */
function makeDirectory(path: string): void {
  try {
    mkdirSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

/** The name of a domain never starts with a dot, so the directory is not in the way of one. */
function lockFile(home: string, name: string): string {
  return join(home, ".locks", name);
}

/**
 * Returns the arguments and the environment of a process of the user, as /proc has them on Linux. macOS hides the
 * environment of its own programs, such as /bin/sleep, but not of a tmux from Homebrew or MacPorts.
 */
export async function wordsOfProcess(pid: string, run = runProcess): Promise<string[]> {
  // -E adds the environment, and the second -w stops ps from cutting the line.
  const { stdout } = await run("/bin/ps", ["-E", "-w", "-w", "-o", "command=", "-p", pid]);
  return stdout.split(/\s+/);
}

/**
 * Returns the path as git, tmux and Claude Code report it. /tmp is a link to /private/tmp, and a disk of a Mac
 * ignores the case, so a path from the config can have another spelling.
 */
export function realPath(path: string): string {
  try {
    // Not "realpathSync": that one follows links, but keeps the case.
    return realpathSync.native(path);
  } catch {
    // The caller reports a path that does not exist.
    return path;
  }
}

/** The logs of the services. launchd has no journal. */
export function serviceLog(home: string, command: string): string {
  return join(home, "logs", `${command}.log`);
}

/**
 * Copies a log that is too large to "<file>.1" and empties it. A rename is not enough, because the service keeps its
 * log open. It appends, so its next line goes to the start of the empty file.
 */
export function rotateServiceLogs(home: string, maxBytes = MAX_LOG_BYTES): void {
  for (const file of [serviceLog(home, "daemon"), serviceLog(home, "web")]) {
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) <= maxBytes) continue;
    copyFileSync(file, `${file}.1`);
    truncateSync(file);
  }
}
