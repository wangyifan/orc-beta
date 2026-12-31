import type { IncomingMessage } from "node:http";
import { isLoopback, webAddress } from "../config.ts";

type Request = Pick<IncomingMessage, "headers" | "method">;

/** Another program on the same host has another port, but it gets the same cookies. Only the origin tells them apart. */
export function isSameOrigin({ headers }: Pick<Request, "headers">): boolean {
  const { origin, host } = headers;
  return origin !== undefined && host !== undefined && URL.canParse(origin) && new URL(origin).host === host;
}

/** True if the browser says that a page of another site, or of another port of this computer, made the request. */
export function isFromOtherSite(request: Pick<Request, "headers">): boolean {
  // "none" is the user: an address, a bookmark, or a link in another program.
  const site = request.headers["sec-fetch-site"];
  if (site !== undefined) return site !== "same-origin" && site !== "none";
  // An older browser. It sends the origin with everything that can change something or read an answer.
  return request.headers.origin !== undefined && !isSameOrigin(request);
}

/**
 * Decides which requests a page without a login answers. Without the cookie, only these rules keep the other websites in
 * the browser of the user away. Returns the reason for a refusal.
 */
export function findRefusal(request: Request, path: string, bind: string[]): string | undefined {
  // A website can let its own name point to 127.0.0.1. For the browser, it is then the same site as this page. The port
  // does not matter: `ssh -L` can use another one.
  const name = (request.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
  if (!namesOf(bind).has(name)) return 'this page has no login, so it answers only at localhost ("make web-token" adds a login)';
  // A link to the page works from everywhere. It must not open in a frame, where another site could lead a click to a button.
  const opensPage = request.method === "GET" && ["/", "/login"].includes(path) && request.headers["sec-fetch-dest"] === "document";
  return isFromOtherSite(request) && !opensPage ? "the request comes from another site" : undefined;
}

/** The names of this computer in the header "Host", as a browser writes them. */
function namesOf(bind: string[]): Set<string> {
  const own = bind.filter(isLoopback).map((address) => new URL(webAddress(address, 80)).hostname);
  return new Set(["localhost", "127.0.0.1", "[::1]", ...own]);
}
