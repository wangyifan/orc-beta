import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { Config, Domain } from "../config.ts";
import { typeOf } from "./filetype.ts";
import { FLOWER_NAMES, flowerPicture, FLOWERS, isFlower } from "./flowers.ts";
import { readOwnFile } from "./ownfile.ts";
import { isRobot, ROBOT_NAMES, robotPicture, ROBOTS, Robots } from "./robots.ts";

// No SVG, because it can hold scripts.
const TYPES = ["image/webp", "image/png", "image/jpeg"];

export interface Avatar {
  content: Buffer;
  type: string;
  /** Changes with the content, so that the browser can keep the picture. */
  version: string;
}

/** What the page shows for a lead. Without `avatar`, it shows letters. */
export interface Look {
  avatar?: Avatar | undefined;
  color?: string | undefined;
}

/** A picture that orc ships, with the color next to it. */
interface Shipped {
  name: string;
  path: string;
  color: string;
}

/** The pictures of the leads. It reads a file again only after a change, because the overview asks once a second. */
export class Avatars {
  private readonly log: (line: string) => void;
  private readonly known = new Map<string, { stamp: string; avatar?: Avatar | undefined; problem?: string | undefined }>();
  private readonly robots: Robots;

  constructor(log: (line: string) => void) {
    this.log = log;
    this.robots = new Robots(log);
  }

  /** Returns the looks by domain. It never throws, because a wrong file must not stop the page. */
  async find(config: Pick<Config, "home" | "domains">): Promise<Map<string, Look>> {
    const chosen = await this.robots.find(config);
    const looks = Object.values(config.domains).map((domain): [string, Look] => {
      const shipped = findShipped(domain.avatar ?? chosen.get(domain.name));
      return [domain.name, { avatar: this.read(domain, shipped), color: domain.avatarColor ?? shipped?.color }];
    });
    return new Map(looks);
  }

  private read({ name, avatar }: Domain, shipped: Shipped | undefined): Avatar | undefined {
    const path = shipped?.path ?? avatar;
    if (path === undefined || path === "none") {
      this.known.delete(name);
      return undefined;
    }
    const old = this.known.get(name);
    const stamp = stampOf(path);
    if (old?.stamp === stamp) return old.avatar;
    try {
      this.known.set(name, { stamp, avatar: readAvatar(path) });
    } catch (error) {
      const source = shipped ? `the picture "${shipped.name}" of the lead "${name}"` : `"avatar" in domains/${name}.yaml`;
      const problem = `${source}: ${(error as Error).message}`;
      if (problem !== old?.problem) this.log(`warning: ${problem}. The page shows letters for this lead.`);
      this.known.set(name, { stamp, problem });
    }
    return this.known.get(name)?.avatar;
  }
}

function findShipped(name: string | undefined): Shipped | undefined {
  if (isRobot(name)) return { name, path: robotPicture(name), color: ROBOTS[name] };
  if (isFlower(name)) return { name, path: flowerPicture(name), color: FLOWERS[name] };
  return undefined;
}

function readAvatar(path: string): Avatar {
  if (!isAbsolute(path)) {
    const names = `a robot (${ROBOT_NAMES.join(", ")}) or a flower (${FLOWER_NAMES.join(", ")})`;
    throw new Error(`must be an absolute path or start with ~/, or be "none" or the name of ${names}`);
  }
  const content = readOwnFile(path);
  const type = typeOf(content);
  if (type === undefined || !TYPES.includes(type)) throw new Error(`${path} is not a WebP, PNG or JPEG file`);
  return { content, type, version: createHash("sha256").update(content).digest("hex").slice(0, 16) };
}

/** Changes with each write to the file. Unlike the time of the content, no copy program can set this time back. */
function stampOf(path: string): string {
  try {
    const { ctimeMs, size, ino } = statSync(path);
    return [path, ctimeMs, size, ino].join("\n");
  } catch (error) {
    return [path, (error as NodeJS.ErrnoException).code].join("\n");
  }
}
