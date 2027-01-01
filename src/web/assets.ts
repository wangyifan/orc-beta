import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, extname, join } from "node:path";
import { shownName } from "../uploads.ts";
import { isImage, typeOf } from "./filetype.ts";

// The same for src/web/ and dist/web/.
const ROOT = join(import.meta.dirname, "../..");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

const FILES: Record<string, string> = {
  "/": "web/index.html",
  "/login": "web/login.html",
  "/style.css": "web/style.css",
  "/icon.svg": "web/icon.svg",
  "/fonts/hack-regular.woff2": "web/fonts/hack-regular.woff2",
  "/fonts/hack-bold.woff2": "web/fonts/hack-bold.woff2",
  "/fonts/hack-italic.woff2": "web/fonts/hack-italic.woff2",
  "/fonts/hack-bolditalic.woff2": "web/fonts/hack-bolditalic.woff2",
  // The page and the server share these modules.
  "/web/filetype.js": "dist/web/filetype.js",
  "/web/heard.js": "dist/web/heard.js",
  "/web/quotes.js": "dist/web/quotes.js",
  "/web/shared.js": "dist/web/shared.js",
  "/vendor/geist.woff2": "node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2",
  "/vendor/marked.js": "node_modules/marked/lib/marked.esm.js",
  "/vendor/xterm.css": "node_modules/@xterm/xterm/css/xterm.css",
  "/vendor/xterm.js": "node_modules/@xterm/xterm/lib/xterm.mjs",
  "/vendor/addon-fit.js": "node_modules/@xterm/addon-fit/lib/addon-fit.mjs",
};

/** What can change how the page works, by its name: no fonts, no picture, and not the login page. */
export function pageFiles(): [name: string, path: string][] {
  const scripts = join(ROOT, "dist/browser");
  const others = Object.entries(FILES).filter(([path]) => path !== "/login" && !/\.(woff2|svg)$/.test(path));
  return [...listScripts(scripts).map((name): [string, string] => [`/app/${name}`, join(scripts, name)]), ...others.map(([path, file]): [string, string] => [path, join(ROOT, file)])];
}

/** `make clean` removes the directories while the server runs, and that must not end it. */
export function listScripts(directory: string): string[] {
  try {
    return readdirSync(directory).filter((name) => /\.[jt]s$/.test(name));
  } catch {
    return [];
  }
}

/** Returns the file for a URL path, or undefined. */
export function findAsset(path: string): string | undefined {
  // The names are plain, so no path leads out of the directory.
  const script = /^\/app\/([a-z-]+\.js)$/.exec(path)?.[1];
  const file = script === undefined ? FILES[path] : `dist/browser/${script}`;
  return file && join(ROOT, file);
}

export function sendAsset(request: IncomingMessage, response: ServerResponse, file: string, change?: (content: string) => string): void {
  let content: Buffer;
  let tag: string;
  try {
    const { mtimeMs } = statSync(file);
    content = readFileSync(file);
    tag = `"${Math.floor(mtimeMs)}-${content.length}"`;
    if (change) {
      content = Buffer.from(change(content.toString()));
      // The file can be the same while the change is another one. The browser must not take the page that it has from before.
      tag = `"${createHash("sha256").update(content).digest("base64url")}"`;
    }
  } catch {
    response.writeHead(404).end("not found");
    return;
  }
  const type = TYPES[extname(file)] ?? "application/octet-stream";
  if (type.startsWith("text/html")) response.setHeader("Content-Security-Policy", contentPolicy(content.toString()));
  // The browser asks each time, so an update of orc shows at once.
  response.setHeader("Cache-Control", "no-cache");
  response.setHeader("ETag", tag);
  if (request.headers["if-none-match"] === tag) response.writeHead(304).end();
  else response.writeHead(200, { "Content-Type": type }).end(content);
}

const PROBLEMS = { wrong: "This password is wrong.", busy: "Too many attempts at the same time. Try again." };

/** The login page has no script. The texts are fixed: nothing from the request goes into the page. */
export function showProblem(html: string, query: URLSearchParams): string {
  const text = query.has("wrong") ? PROBLEMS.wrong : query.has("busy") ? PROBLEMS.busy : undefined;
  return text === undefined ? html : html.replace(/(<p id="wrong"[^>]*) hidden>/, `$1>${text}`);
}

/**
 * Sends a file that the user added to a prompt. The browser shows only an image. It saves all other files,
 * because an SVG or HTML file could run a script as a page of orc.
 */
export function sendUpload(response: ServerResponse, path: string): void {
  const content = readFileSync(path);
  const type = typeOf(content);
  const headers = {
    "Content-Type": type !== undefined && isImage(type) ? type : "application/octet-stream",
    "Content-Disposition": `${isImage(type) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(shownName(basename(path)))}`,
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox",
    // The content of a name never changes.
    "Cache-Control": "private, max-age=86400, immutable",
  };
  response.writeHead(200, headers).end(content);
}

/** Transcripts have text from anywhere, so the page runs no script and loads no file from another place. */
function contentPolicy(html: string): string {
  const inline = [...html.matchAll(/<script type="importmap">(.*?)<\/script>/gs)].map(([, script = ""]) => {
    return `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
  });
  return [
    "default-src 'none'",
    `script-src ${["'self'", ...inline].join(" ")}`,
    // xterm.js writes style elements.
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "connect-src 'self'",
    "img-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}
