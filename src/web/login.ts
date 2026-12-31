import type { ServerResponse } from "node:http";
import { isIPv6 } from "node:net";
import { isLoopback, type WebConfig } from "../config.ts";
import { OrcError } from "../errors.ts";
import { isToken, loginCookie, readToken, signingSecret } from "./auth.ts";

/** After a wrong password, orc looks at the next one only after this time. */
const PAUSE_MS = 1_000;
/** For each address. The oldest attempt makes place for a new one. */
const MAX_WAITING = 100;

export type LoginResult = { cookie: string } | { problem: "wrong" | "busy" };

interface Attempt {
  password: string;
  finish: (result: LoginResult) => void;
  fail: (error: unknown) => void;
}

/** What waits from one computer. */
interface Source {
  attempts: Attempt[];
  looks: number;
}

/** The login of the page. All addresses of `orc web` share one, so that they also share the memory and the pauses. */
export class Login {
  private readonly web: Pick<WebConfig, "tokenFile" | "bind">;
  private readonly home: string;
  private readonly pause: number;
  /** True after the first look at a token file, also a wrong one. A file that goes away then never opens the page. */
  private isRequired = false;
  /** By address. */
  private readonly waiting = new Map<string, Source>();
  private timer: NodeJS.Timeout | undefined;
  private pauseEnd = 0;

  /** Only the tests have a shorter pause. */
  constructor(web: Pick<WebConfig, "tokenFile" | "bind">, home: string, pause = PAUSE_MS) {
    this.web = web;
    this.home = home;
    this.pause = pause;
  }

  /** Returns what signs the cookies, or undefined if the page has no login. */
  read(): string | undefined {
    const token = this.readToken();
    return token === undefined ? undefined : signingSecret(this.home, token);
  }

  /**
   * Looks at a password. After a wrong one, all requests together get only one look each second, so parallel requests do not
   * help to try many. The addresses take turns, so an attack from another computer costs the user one second. From one
   * address, orc takes the newest attempt and the one before it in turn. An attack sends a new attempt after each answer, so
   * with the oldest first, the user would wait behind all of it, and with only the newest, perhaps for ever.
   */
  check(password: string, address: string, response: ServerResponse): Promise<LoginResult> {
    return new Promise((finish, fail) => {
      if (response.closed) return finish({ problem: "busy" }); // Nobody waits for the answer.
      const attempt: Attempt = { password, finish, fail };
      const name = nameOf(address);
      const source = this.waiting.get(name) ?? { attempts: [], looks: 0 };
      this.waiting.set(name, source);
      const { attempts } = source;
      attempts.push(attempt);
      if (attempts.length > MAX_WAITING) attempts.shift()?.finish({ problem: "busy" });
      // Nobody waits for the answer any more.
      response.once("close", () => attempts.includes(attempt) && attempts.splice(attempts.indexOf(attempt), 1));
      this.next();
    });
  }

  private next(): void {
    while (this.timer === undefined && this.waiting.size > 0) {
      const rest = this.pauseEnd - performance.now();
      if (rest > 0) {
        this.timer = setTimeout(() => {
          this.timer = undefined;
          this.next();
        }, rest).unref();
        return;
      }
      for (const [name, source] of this.waiting) {
        const { attempts } = source;
        const [attempt] = attempts.splice(Math.max(0, attempts.length - 1 - (source.looks++ % 2)), 1);
        // To the end of the row, or away.
        this.waiting.delete(name);
        if (attempts.length > 0) this.waiting.set(name, source);
        if (attempt) this.decide(attempt);
        break;
      }
    }
  }

  private decide({ password, finish, fail }: Attempt): void {
    try {
      const token = this.readToken();
      if (token !== undefined && isToken(token, password)) return finish({ cookie: loginCookie(signingSecret(this.home, token)) });
      this.pauseEnd = performance.now() + this.pause;
      finish({ problem: "wrong" });
    } catch (error) {
      fail(error);
    }
  }

  private readToken(): string | undefined {
    const wasRequired = this.isRequired;
    this.isRequired = true;
    const token = readToken(this.web, this.home);
    if (token !== undefined) return token;
    if (wasRequired) {
      throw new OrcError('the web token is missing, and the page had a login before. "make web-token" writes a new one, and "make restart-web" switches the login off');
    }
    this.isRequired = false;
    return undefined;
  }
}

/** A user of this computer has many addresses, such as 127.0.0.2. */
function nameOf(address: string): string {
  return address === "" || isLoopback(address) ? "this computer" : isIPv6(address) ? address.replace(/^::ffff:/, "") : address;
}
