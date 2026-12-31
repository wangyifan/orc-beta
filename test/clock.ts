import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";

const STEP_MS = 10;

/**
 * Runs the action with a clock that does not wait: each round of the event loop is 10 ms for `Date.now`, `setTimeout`
 * and the `sleep` of orc. All of them keep their order, so a time limit of 5 s still ends after 5 s of this clock.
 * Only for an action that waits for nothing real, such as a process or a request: that would come too late.
 */
export async function withFastClock<T>(action: () => Promise<T>): Promise<T> {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  // Without this, `import { setTimeout as sleep } from "node:timers/promises"` keeps the real one.
  syncBuiltinESMExports();
  let round = setImmediate(function step() {
    mock.timers.tick(STEP_MS);
    round = setImmediate(step);
  });
  try {
    return await action();
  } finally {
    clearImmediate(round);
    mock.timers.reset();
    syncBuiltinESMExports();
  }
}
