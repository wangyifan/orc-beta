import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { tryLock, withLock } from "../src/lock.ts";

/**
 * A process that fights for a lock. `test/lock.test.ts` and the trial on a Mac start it.
 *
 * usage: lock-child.ts hold <home>             takes the lock, prints "locked" and keeps it
 *        lock-child.ts fight <home> <rounds>   takes the lock again and again, and fails if somebody else has it too
 */
const [action, home = "", rounds = "0"] = process.argv.slice(2);

if (action === "hold") {
  if (!(await tryLock(home, "fight"))) throw new Error("the lock is taken");
  console.log("locked");
  setInterval(() => {}, 60_000);
} else {
  const inside = join(home, "inside");
  for (let i = 0; i < Number(rounds); i++) {
    await withLock(home, "fight", async () => {
      // "wx" fails if the file exists, so if another process is in here.
      writeFileSync(inside, "", { flag: "wx" });
      await sleep(i % 3);
      appendFileSync(join(home, "rounds"), ".");
      rmSync(inside);
    });
    await sleep(i % 2);
  }
}
