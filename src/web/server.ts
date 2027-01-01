import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { PresentAccount } from "../account.ts";
import type { Context } from "../commands.ts";
import { findDomain, loadConfig, SOUNDS, type WebConfig } from "../config.ts";
import { OrcError } from "../errors.ts";
import { findSession } from "../sessions.ts";
import { LEAD } from "../state.ts";
import type { Tmux } from "../tmux.ts";
import { findUpload, saveUpload } from "../uploads.ts";
import { ACTIONS, QUERIES } from "./actions.ts";
import type { ActionResult, ErrorResult, Sound, UploadResult } from "./api.ts";
import { findAsset, sendAsset, sendUpload, showProblem } from "./assets.ts";
import { isLoggedIn } from "./auth.ts";
import { Avatars } from "./avatar.ts";
import { Builds } from "./build.ts";
import { MAX_FILE_BYTES } from "./filetype.ts";
import { Live, updatePages } from "./live.ts";
import type { Login } from "./login.ts";
import { findRefusal, isFromOtherSite, isSameOrigin } from "./origin.ts";
import { readSound } from "./sound.ts";
import { Terminals } from "./terminal.ts";

const MAX_BODY_BYTES = 1024 * 1024;
/** Attempts to log in wait in the memory. */
const MAX_LOGIN_BYTES = 16 * 1024;

export interface WebOptions {
  home: string;
  /** The config from the start of `orc web`. A change of it needs a restart, except for the sounds. */
  web: WebConfig;
  /** One for all addresses. */
  login: Login;
  tmux: Tmux;
  env: NodeJS.ProcessEnv;
  /** One for all addresses, so that Claude Code hears the question only once. */
  account: PresentAccount;
  log: (line: string) => void;
}

export interface WebServer {
  server: Server;
  /** Closes all connections. */
  stop: () => void;
}

/**
 * The web UI. It keeps only the files that the user adds to a prompt, the pictures in the answers, the robot of each
 * lead, and the order of the leads. Each request reads the files of orc, tmux and the transcripts, and each other action is an
 * orc command. So a restart changes nothing for the agents.
 */
export function createWebServer({ home, web, login, tmux, env, account, log }: WebOptions): WebServer {
  const makeContext = () => ({ config: loadConfig(home), tmux, env });
  const avatars = new Avatars(log);
  const builds = new Builds();
  const live = new Live(makeContext, avatars, web, account);
  const terminals = new Terminals(makeContext, log);
  const soundProblems = new Map<Sound, string | undefined>();

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { method = "GET" } = request;
    const { pathname: path, searchParams } = new URL(request.url ?? "/", "http://localhost");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    // No other site can show or load an answer. Another program on the same host gets the same cookie. The page and the
    // files of the user have a longer policy.
    response.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");

    const secret = login.read();
    if (secret === undefined) {
      const refusal = findRefusal(request, path, web.bind);
      if (refusal !== undefined) return sendError(response, 403, refusal);
      // A site that has opened the page in a new window cannot change its address later.
      response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    }
    if (path === "/login" && method === "POST" && secret !== undefined) return logIn(request, response);
    if (path === "/login" && secret === undefined) return void response.writeHead(303, { Location: "/" }).end();
    if (secret !== undefined && !isLoggedIn(secret, request) && !["/login", "/style.css", "/icon.svg", "/vendor/geist.woff2"].includes(path)) {
      if (path.startsWith("/api/")) return sendError(response, 401, "log in first");
      response.writeHead(303, { Location: "/login" }).end();
      return;
    }

    if (method === "GET") {
      const asset = findAsset(path);
      if (asset) {
        const changes: Record<string, (html: string) => string> = { "/": (html) => builds.mark(html), "/login": (html) => showProblem(html, searchParams) };
        return sendAsset(request, response, asset, changes[path]);
      }
      if (path.startsWith("/files/")) {
        const upload = findRequested(path);
        return upload === undefined ? sendError(response, 404, "not found") : sendUpload(response, upload);
      }
      if (path === "/api/events") {
        const [chat, open, own] = ["session", "open", "build"].map((name) => searchParams.get(name) ?? undefined);
        const build = own === undefined ? undefined : () => builds.compare(own);
        return live.add(response, { chat, open, build, limit: searchParams.has("all") ? Infinity : undefined });
      }
    }
    if (method === "GET" && path === "/api/sound") return sendSound(response, searchParams.get("name"));
    if (method === "GET" && path === "/api/avatar") return sendAvatar(response, searchParams);
    const name = /^\/api\/([a-z]+)$/.exec(path)?.[1] ?? "";
    if (method === "GET" && Object.hasOwn(QUERIES, name)) {
      const context = { config: loadConfig(home), tmux, env, print: () => {}, warn: () => {} };
      return sendJson(response, 200, await QUERIES[name]?.(context, Object.fromEntries(searchParams)));
    }
    if (method === "POST" && (name === "upload" || Object.hasOwn(ACTIONS, name))) {
      if (!isSameOrigin(request)) return sendError(response, 403, "the request comes from another site");
      if (name === "upload") return sendJson(response, 200, await receiveUpload(request, searchParams));
      const input = parseJson((await readBody(request)).toString("utf8"));
      const output: string[] = [];
      const print = (line: string) => void output.push(line);
      const context: Context = { config: loadConfig(home), tmux, env, print, warn: (line) => print(`warning: ${line}`) };
      try {
        await ACTIONS[name]?.(context, input);
      } finally {
        // An action that fails can also have changed something.
        updatePages();
      }
      const result: ActionResult = { output };
      return sendJson(response, 200, result);
    }
    sendError(response, 404, "not found");
  }

  async function logIn(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Otherwise a website could take the time for the attempts of the user.
    if (isFromOtherSite(request) && request.headers["sec-fetch-site"] !== undefined) return sendError(response, 403, "the request comes from another site");
    const password = new URLSearchParams((await readBody(request, MAX_LOGIN_BYTES)).toString("utf8")).get("token") ?? "";
    const result = await login.check(password, request.socket.remoteAddress ?? "", response);
    if ("cookie" in result) response.writeHead(303, { Location: "/", "Set-Cookie": result.cookie }).end();
    else response.writeHead(303, { Location: `/login?${result.problem}` }).end();
  }

  /** Sends a sound file of the user. Without one, the answer is empty. The page then uses its own sound. */
  function sendSound(response: ServerResponse, name: string | null): void {
    const sound = SOUNDS.find((known) => known === name);
    if (sound === undefined) return sendError(response, 404, "not found");
    const path = loadConfig(home).web.sounds[sound];
    const file = path === undefined ? undefined : readSound(sound, path);
    const problem = file && "problem" in file ? file.problem : undefined;
    // Each page asks at its start. One line is enough.
    if (problem !== undefined && problem !== soundProblems.get(sound)) log(`warning: ${problem}. The page uses its own sound for it.`);
    soundProblems.set(sound, problem);
    if (file === undefined) response.writeHead(204).end();
    else if ("problem" in file) sendError(response, 404, file.problem);
    // "no-store": a new file at the same path applies after a reload of the page.
    else response.writeHead(200, { "Content-Type": file.type, "Cache-Control": "no-store" }).end(file.content);
  }

  /** Sends the picture of a lead. The request names only the domain, and the server finds the file. */
  async function sendAvatar(response: ServerResponse, query: URLSearchParams): Promise<void> {
    const name = query.get("domain") ?? "";
    const avatar = (await avatars.find(loadConfig(home))).get(name)?.avatar;
    if (avatar === undefined) return sendError(response, 404, "not found");
    // The content of a version never changes. Another version is an old page, or a file that has just changed.
    const cache = query.get("version") === avatar.version ? "private, max-age=86400, immutable" : "no-store";
    response.writeHead(200, { "Content-Type": avatar.type, "Cache-Control": cache }).end(avatar.content);
  }

  /** Saves the body of the request as a file. It is not an action, because it has another limit and no JSON. */
  async function receiveUpload(request: IncomingMessage, query: URLSearchParams): Promise<UploadResult> {
    const context: Context = { ...makeContext(), print: () => {}, warn: () => {} };
    const id = query.get("session") ?? "";
    const domain = /^([^/]+)\/lead$/.exec(id)?.[1];
    // A lead does not have to run: its mail waits for the next start.
    const session = domain === undefined ? await findSession(context, [id]) : { domain: findDomain(context.config, domain).name, name: LEAD, state: undefined };
    const content = await readBody(request, MAX_FILE_BYTES);
    return { file: saveUpload(home, session, query.get("name") ?? "", content) };
  }

  /** Finds the file of /files/<domain>/<session>/<file>. */
  function findRequested(path: string): string | undefined {
    const [domain = "", session = "", file = "", ...rest] = path.split("/").slice(2);
    if (rest.length > 0 || !Object.hasOwn(loadConfig(home).domains, domain)) return undefined;
    try {
      return findUpload(home, domain, session, decodeURIComponent(file));
    } catch (error) {
      if (error instanceof URIError) return undefined;
      throw error;
    }
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: Error) => {
      const expected = error instanceof OrcError || "code" in error;
      if (!expected) log(`error: ${request.method} ${request.url}: ${error.stack}`);
      if (response.headersSent) response.destroy();
      else sendError(response, expected ? 400 : 500, expected ? error.message : "orc web has a bug, see its log");
    });
  });

  server.on("upgrade", (request, connection, head) => {
    connection.on("error", () => connection.destroy());
    let params: URLSearchParams | undefined;
    try {
      // An error here would end `orc web`. The path "//" is no valid address, and each website can ask for it.
      const { pathname, searchParams } = new URL(request.url ?? "/", "http://localhost");
      const secret = login.read();
      const isAllowed = secret === undefined ? findRefusal(request, pathname, web.bind) === undefined : isLoggedIn(secret, request);
      if (pathname === "/api/terminal" && isAllowed && isSameOrigin(request)) params = searchParams;
    } catch (error) {
      log(`error: ${(error as Error).message}`);
    }
    if (params) terminals.open(request, connection, head, params);
    else connection.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
  });

  function stop(): void {
    server.close();
    server.closeAllConnections();
    terminals.closeAll();
  }
  return { server, stop };
}

async function readBody(request: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  // By default, an early end of the loop closes the connection, and the browser gets no answer.
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw new OrcError(`the request is too large (at most ${limit < 1024 * 1024 ? `${limit / 1024} KB` : `${limit / 1024 / 1024} MB`})`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJson(body: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(body);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // The error below is for both cases.
  }
  throw new OrcError("the request must be a JSON object");
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(value));
}

function sendError(response: ServerResponse, status: number, error: string): void {
  const result: ErrorResult = { error };
  sendJson(response, status, result);
}
