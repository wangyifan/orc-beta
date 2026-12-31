import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { defaultTokenFile, isLoopback, type WebConfig } from "../config.ts";
import { OrcError } from "../errors.ts";
import { createFile, replaceFile } from "../files.ts";

const COOKIE = "orc_login";
const LIFETIME_S = 30 * 24 * 3600;
export const MIN_LENGTH = 8;
/** Nobody can guess a random token of this length. A shorter password always needs a key for the cookies. */
const LONG = 16;

/**
 * Reads the token that logs a browser in. Returns undefined if the page has no login: the default file is not there, and
 * only this computer can reach the page. Each other problem is an error, so that no mistake opens the page.
 */
export function readToken({ tokenFile: file, bind }: Pick<WebConfig, "tokenFile" | "bind">, home: string): string | undefined {
  let token: string;
  let mode: number;
  try {
    token = readFileSync(file, "utf8").trim();
    ({ mode } = statSync(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    // A link to nothing is a file that got lost.
    if (file !== defaultTokenFile(home) || lstatSync(file, { throwIfNoEntry: false })) {
      throw new OrcError(`the web token is missing: there is no file ${file}. Run "make web-token" in the directory of orc, which writes it`);
    }
    const open = bind.find((address) => !isLoopback(address));
    if (open === undefined) return undefined;
    throw new OrcError(
      `the page has no login, and other computers can reach the address ${open} of "web.bind". Run "make web-token" in the directory of orc to add a login, or remove the address from config.yaml`,
    );
  }
  if (mode & 0o077) throw new OrcError(`other users can read the web token (run "chmod 600 ${file}")`);
  if (token.length < MIN_LENGTH) throw new OrcError(`the web token in ${file} must have at least ${MIN_LENGTH} characters`);
  return token;
}

/** Writes a new token, and logs all browsers out, also if the token is the same as before. */
export function writeToken({ tokenFile }: Pick<WebConfig, "tokenFile">, home: string, token: string): void {
  // The key first: with the new token and the old key, a login would last only a moment.
  replaceFile(keyFile(home), `${randomSecret()}\n`, 0o600);
  replaceFile(tokenFile, `${token}\n`, 0o600);
}

export function randomSecret(): string {
  return randomBytes(24).toString("hex");
}

/**
 * Returns what signs the cookies. A cookie is one more way to try a password: a program can sign one with each word of a
 * list, and the server cannot slow down the requests of all pages. So a random key is a part of the signature. An older
 * installation has a long token and no key, and there the token signs alone, so that its cookies stay valid.
 */
export function signingSecret(home: string, token: string): string {
  const file = keyFile(home);
  let key = readKey(file);
  if (key === undefined && token.length < LONG) {
    createFile(file, `${randomSecret()}\n`, 0o600);
    key = readKey(file);
  }
  if (key === undefined) return token;
  if (key === "") throw new OrcError(`${file} is empty. Delete it, or run "make web-token"`);
  return `${key}:${token}`;
}

function keyFile(home: string): string {
  return join(home, "web-key");
}

function readKey(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** A terminal and a browser can write the same letter in two ways, for example "é". */
export function isToken(token: string, attempt: string): boolean {
  return isEqual(token.normalize(), attempt.trim().normalize());
}

/**
 * The cookie is an expiry time and its signature. The server keeps no list of logins, so a restart logs nobody out, and
 * a new token logs everybody out.
 */
export function loginCookie(secret: string, now = Date.now()): string {
  const expires = String(Math.floor(now / 1000) + LIFETIME_S);
  // Not "Strict": then a link in Slack would open the login page. Not "Secure": Tailscale encrypts, but it is HTTP.
  return `${COOKIE}=${expires}.${sign(secret, expires)}; Path=/; Max-Age=${LIFETIME_S}; HttpOnly; SameSite=Lax`;
}

export function isLoggedIn(secret: string, { headers }: Pick<IncomingMessage, "headers">, now = Date.now()): boolean {
  const cookies = (headers.cookie ?? "").split(";").map((cookie) => cookie.trim());
  const [expires = "", signature = ""] = (cookies.find((cookie) => cookie.startsWith(`${COOKIE}=`)) ?? "").slice(COOKIE.length + 1).split(".");
  return isEqual(sign(secret, expires), signature) && Number(expires) * 1000 > now;
}

function sign(secret: string, text: string): string {
  return createHmac("sha256", secret).update(text).digest("base64url");
}

// The hashes have the same length, and the time of the comparison tells nothing about the token.
function isEqual(a: string, b: string): boolean {
  const hash = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(hash(a), hash(b));
}
