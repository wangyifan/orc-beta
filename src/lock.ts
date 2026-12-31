import { createHash } from "node:crypto";
import { connect, createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { isFileLocked, isMac, tryFileLock } from "./macos.ts";

/**
 * Locks between orc processes. A lock is a listening socket in the abstract namespace of Linux.
 * The kernel removes it when the process ends, so a crash leaves no stale lock. macOS has no such sockets, so
 * `macos.ts` locks a file there. The kernel releases that lock in the same way.
 */

type Unlock = () => Promise<void>;

/** Returns undefined if another process has the lock. */
export function tryLock(home: string, name: string): Promise<Unlock | undefined> {
  if (isMac) return tryFileLock(home, name);
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") resolve(undefined);
      else reject(error);
    });
    server.listen(address(home, name), () => resolve(() => new Promise((done) => server.close(() => done()))));
  });
}

/** Waits for the lock, runs the action and releases the lock. */
export async function withLock<T>(home: string, name: string, action: () => Promise<T>): Promise<T> {
  let unlock: Unlock | undefined;
  while (!(unlock = await tryLock(home, name))) await sleep(20);
  try {
    return await action();
  } finally {
    await unlock();
  }
}

export async function isLocked(home: string, name: string): Promise<boolean> {
  if (isMac) return isFileLocked(home, name);
  return new Promise((resolve) => {
    const socket = connect(address(home, name));
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

// A socket address has at most 107 bytes, so the home directory goes in as a hash.
function address(home: string, name: string): string {
  return `\0orc-${createHash("sha256").update(home).digest("hex").slice(0, 16)}-${name}`;
}
