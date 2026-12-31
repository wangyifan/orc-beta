import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { defaultTokenFile } from "../config.ts";
import { OrcError } from "../errors.ts";

const COOKIE = "orc_login";
const LIFETIME_S = 30 * 24 * 3600;
const MIN_LENGTH = 16;

/** Reads the token that logs a browser in. */
export function readToken(file: string, home: string): string {
  let token: string;
  let mode: number;
  try {
    token = readFileSync(file, "utf8").trim();
    ({ mode } = statSync(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (file === defaultTokenFile(home)) throw new OrcError('the web token is missing. Run "orc init", which creates it');
    throw new OrcError(`the web token is missing. Create it with:\n  (umask 077; openssl rand -hex 24 > ${file})`);
  }
  if (mode & 0o077) throw new OrcError(`other users can read the web token (run "chmod 600 ${file}")`);
  if (token.length < MIN_LENGTH) throw new OrcError(`the web token in ${file} must have at least ${MIN_LENGTH} characters`);
  return token;
}

export function isToken(token: string, attempt: string): boolean {
  return isEqual(token, attempt);
}

/**
 * The cookie is an expiry time and its signature with the token. The server keeps no list of logins,
 * so a restart logs nobody out, and a new token logs everybody out.
 */
export function loginCookie(token: string, now = Date.now()): string {
  const expires = String(Math.floor(now / 1000) + LIFETIME_S);
  // Not "Strict": then a link in Slack would open the login page. Not "Secure": Tailscale encrypts, but it is HTTP.
  return `${COOKIE}=${expires}.${sign(token, expires)}; Path=/; Max-Age=${LIFETIME_S}; HttpOnly; SameSite=Lax`;
}

export function isLoggedIn(token: string, { headers }: Pick<IncomingMessage, "headers">, now = Date.now()): boolean {
  const cookies = (headers.cookie ?? "").split(";").map((cookie) => cookie.trim());
  const [expires = "", signature = ""] = (cookies.find((cookie) => cookie.startsWith(`${COOKIE}=`)) ?? "").slice(COOKIE.length + 1).split(".");
  return isEqual(sign(token, expires), signature) && Number(expires) * 1000 > now;
}

/** Another program on the same host has another port, but it gets the same cookies. Only the origin tells them apart. */
export function isSameOrigin({ headers }: Pick<IncomingMessage, "headers">): boolean {
  const { origin, host } = headers;
  return origin !== undefined && host !== undefined && URL.canParse(origin) && new URL(origin).host === host;
}

function sign(token: string, text: string): string {
  return createHmac("sha256", token).update(text).digest("base64url");
}

// The hashes have the same length, and the time of the comparison tells nothing about the token.
function isEqual(a: string, b: string): boolean {
  const hash = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(hash(a), hash(b));
}
