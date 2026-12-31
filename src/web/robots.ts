import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../config.ts";
import { replaceFile } from "../files.ts";
import { withLock } from "../lock.ts";
import { robotFile } from "../state.ts";

/** The robots of orc and the color next to each picture. New leads get them in this order. */
export const ROBOTS = {
  builder: "#34536a",
  scout: "#6a2c44",
  watcher: "#843c20",
  archivist: "#295840",
  rigger: "#b4893b",
  courier: "#b0203c",
  forecaster: "#40857f",
  locksmith: "#524393",
  surveyor: "#817e30",
  miner: "#d9705f",
};

export type Robot = keyof typeof ROBOTS;

export const ROBOT_NAMES = Object.keys(ROBOTS) as Robot[];

// The same for src/web/ and dist/web/.
const PICTURES = join(import.meta.dirname, "../../web/robots");

export function robotPicture(robot: Robot): string {
  return join(PICTURES, `${robot}.webp`);
}

export function isRobot(name: string | undefined): name is Robot {
  return name !== undefined && Object.hasOwn(ROBOTS, name);
}

/**
 * Gives a robot to each lead without `avatar`. The user knows a lead by its face, so the choice is in a file and
 * nothing changes it later. Only `orc web` writes that file, but it can run more than once.
 */
export class Robots {
  private readonly log: (line: string) => void;
  /** The last known choices. A choice that orc cannot save is only here. */
  private readonly chosen = new Map<string, Robot>();
  private readonly problems = new Map<string, string>();

  constructor(log: (line: string) => void) {
    this.log = log;
  }

  /** Returns the robots by domain. It never throws, because the page also works with letters. */
  async find(config: Pick<Config, "home" | "domains">): Promise<Map<string, Robot>> {
    const { home, domains } = config;
    const names = Object.values(domains).flatMap(({ name, avatar }) => (avatar === undefined ? [name] : []));
    if (this.recall(home, names).length > 0) {
      try {
        // With the lock, two processes cannot give the same robot to two new leads.
        await withLock(home, "robots", async () => this.choose(config, names));
      } catch (error) {
        this.report("", `cannot choose a robot: ${(error as Error).message}`);
      }
    }
    return new Map(names.flatMap((name) => (this.chosen.has(name) ? [[name, this.chosen.get(name)!]] : [])));
  }

  /** Reads the saved choices. Returns the leads without one. */
  private recall(home: string, names: string[]): string[] {
    return names.filter((name) => {
      const robot = readRobot(home, name);
      if (robot) this.chosen.set(name, robot);
      return robot === undefined;
    });
  }

  private choose({ home, domains }: Pick<Config, "home" | "domains">, names: string[]): void {
    const named = Object.values(domains).flatMap(({ avatar }) => (isRobot(avatar) ? [avatar] : []));
    for (const name of this.recall(home, names)) {
      const shown = names.flatMap((other) => this.chosen.get(other) ?? []);
      const robot = this.chosen.get(name) ?? pick(home, named, shown);
      this.chosen.set(name, robot);
      try {
        replaceFile(robotFile(home, name), `${robot}\n`);
        this.problems.delete(name);
      } catch (error) {
        this.report(name, `cannot save the robot of the lead "${name}", so it can change after a restart: ${(error as Error).message}`);
      }
    }
  }

  /** The page asks once a second. One line is enough. */
  private report(name: string, problem: string): void {
    if (this.problems.get(name) !== problem) this.log(`warning: ${problem}`);
    this.problems.set(name, problem);
  }
}

/** `named` are the robots in domain files, and `shown` those that other leads have already. */
function pick(home: string, named: Robot[], shown: Robot[]): Robot {
  const free = ROBOT_NAMES.filter((robot) => !named.includes(robot));
  // A lead with another picture and a removed domain can come back, and then they still have their robot.
  const saved = readdirSync(home).flatMap((name) => readRobot(home, name) ?? []);
  return leastUsed(leastUsed(free.length > 0 ? free : ROBOT_NAMES, shown), saved)[0]!;
}

function leastUsed(robots: Robot[], used: Robot[]): Robot[] {
  const count = (robot: Robot) => used.filter((other) => other === robot).length;
  const least = Math.min(...robots.map(count));
  return robots.filter((robot) => count(robot) === least);
}

/** Returns undefined without a file, and also for a broken one: the next choice replaces it. */
function readRobot(home: string, domain: string): Robot | undefined {
  try {
    const name = readFileSync(robotFile(home, domain), "utf8").trim();
    return isRobot(name) ? name : undefined;
  } catch {
    return undefined;
  }
}
