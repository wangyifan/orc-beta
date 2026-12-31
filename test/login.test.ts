import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { Agent, request, type IncomingHttpHeaders } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import { loadConfig } from "../src/config.ts";
import { runLead } from "../src/lead.ts";
import { findAsset } from "../src/web/assets.ts";
import { isLoggedIn, isToken, loginCookie, writeToken } from "../src/web/auth.ts";
import { Login } from "../src/web/login.ts";
import { runWeb } from "../src/web/command.ts";
import { createWebServer, type WebServer } from "../src/web/server.ts";
import { Fixture } from "./fixture.ts";

const TOKEN = "a-long-test-token";
const LINK = { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

let f: Fixture;
let web: WebServer;
let port: number;
let tokenFile: string;

beforeEach(async () => {
  f = new Fixture();
  tokenFile = join(f.home, "web-token");
  mkdirSync(join(f.home, "domains"), { recursive: true });
  writeFileSync(join(f.home, "config.yaml"), "max_workers_total: 4\n");
  writeFileSync(join(f.home, "domains/web.yaml"), `name: web\nrepos: {app: ${f.repo}}\nmax_workers: 2\n`);
  await f.run(runLead, "start", "web");
  await f.startWorker();
  await start();
});

afterEach(() => {
  web.stop();
  f.dispose();
});

async function start(bind = ["127.0.0.1"], pause?: number): Promise<void> {
  const config = { ...loadConfig(f.home).web, bind };
  web = createWebServer({ home: f.home, web: config, login: new Login(config, f.home, pause), tmux: f.tmux, env: f.env, account: f.account, log: () => {} });
  // All addresses of this computer, so that a test can come from several ones.
  await once(web.server.listen(0, "0.0.0.0"), "listening");
  ({ port } = web.server.address() as AddressInfo);
}

async function restart(bind?: string[], pause?: number): Promise<void> {
  web.stop();
  await start(bind, pause);
}

const addToken = (token = TOKEN) => writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
const cookieFor = (secret: string) => loginCookie(secret).split(";")[0] ?? "";

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

/** Unlike fetch, this can send each header. The answer of the events never ends, so only its start counts. */
function send(path: string, headers: Record<string, string> = {}, { method = "GET", body = "", from = "127.0.0.1" } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const call = request({ host: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers }, localAddress: from, agent: new Agent() }, (response) => {
      const answer = { status: response.statusCode ?? 0, headers: response.headers, body: "" };
      const finish = () => (resolve(answer), call.destroy());
      response.on("data", (data) => {
        answer.body += data;
        if (answer.headers["content-type"] === "text/event-stream") finish();
      });
      response.on("end", finish).on("error", finish);
    });
    call.on("error", reject).end(body);
  });
}

const own = () => ({ origin: `http://127.0.0.1:${port}`, "sec-fetch-site": "same-origin" });
const act = (headers: Record<string, string>) => send("/api/order", headers, { method: "POST", body: JSON.stringify({ domains: ["web"] }) });

/** Returns the status of the answer, or 101 for a terminal that opens. */
async function openTerminal(headers: Record<string, string>): Promise<number> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/terminal?session=web/none&cols=80&rows=24`, { headers, handshakeTimeout: 2_000 });
  const status = await new Promise<number>((resolve) => {
    socket.on("open", () => resolve(101)).on("unexpected-response", (_, { statusCode = 0 }) => resolve(statusCode)).on("error", () => resolve(0));
  });
  socket.on("error", () => {}).terminate();
  return status;
}

/** One request of each kind, with the same headers. */
async function statusOfAll(headers: Record<string, string>): Promise<Record<string, number>> {
  const uploads = join(f.home, "web/files/t");
  const paths = { page: "/", script: "/app/main.js", style: "/style.css", query: "/api/proposals", config: "/api/config", events: "/api/events", avatar: "/api/avatar?domain=web", sound: "/api/sound?name=done", file: "/files/web/t/none.png" };
  const script = findAsset(paths.script);
  assert.ok(script);
  const isBuilt = existsSync(script);
  const result: Record<string, number> = {};
  for (const [name, path] of Object.entries(paths)) result[name] = (await send(path, headers)).status;
  // Only a build makes this file, and the tests need no build. A request that is refused never gets to the 404.
  if (!isBuilt && result.script === 404) result.script = 200;
  result.action = (await act(headers)).status;
  result.upload = (await send("/api/upload?session=web/t&name=a.txt", headers, { method: "POST", body: "text" })).status;
  result.terminal = await openTerminal(headers);
  assert.ok(result.upload === 200 || !existsSync(uploads), "the upload wrote a file");
  return result;
}

const ALL = ["page", "script", "style", "query", "config", "events", "avatar", "sound", "file", "action", "upload", "terminal"];
const refused = (status = 403) => Object.fromEntries(ALL.map((name) => [name, status]));

test("without a token, the page has no login, and all of it works", async () => {
  const status = await statusOfAll({ ...own(), host: `127.0.0.1:${port}` });
  assert.deepEqual(status, { ...refused(200), sound: 204, file: 404, avatar: 200, terminal: 101 });
  const login = await send("/login");
  assert.deepEqual([login.status, login.headers.location], [303, "/"]);
  // The page of the login can still be open in a browser.
  const old = await send("/login", { origin: "null", "sec-fetch-site": "same-origin" }, { method: "POST", body: "token=x" });
  assert.deepEqual([old.status, old.headers.location, old.headers["set-cookie"]], [303, "/", undefined]);
  assert.deepEqual(readdirSync(f.home).filter((name) => name.startsWith("web-")), []);
});

test("without a login, only the names of this computer reach the page, with each port", async () => {
  for (const host of ["localhost", "localhost:9000", "127.0.0.1", "127.0.0.1:9000", "[::1]:4680"]) {
    assert.equal((await send("/", { host })).status, 200, host);
    // `ssh -L` with another port.
    assert.equal((await act({ host, origin: `http://${host}` })).status, 200, host);
  }
  assert.equal((await send("/", { host: "LOCALHOST" })).status, 200);
  for (const host of ["evil.example", `evil.example:${port}`, "localhost.evil.example", "127.0.0.1.evil.example", "x@127.0.0.1", "0.0.0.0", "127.0.0.2", "100.64.0.7", "box.tail1234.ts.net"]) {
    const { status, body } = await send("/", { host, ...LINK, "sec-fetch-site": "none" });
    assert.equal(status, 403, host);
    assert.match(body, /only at localhost/);
  }
  for (const text of ["GET / HTTP/1.0\r\n\r\n", "GET / HTTP/1.1\r\nHost:\r\n\r\n", `GET http://127.0.0.1/ HTTP/1.1\r\nHost: evil.example\r\n\r\n`]) {
    const socket = connect(port, "127.0.0.1");
    socket.write(text);
    const [answer] = await once(socket.setEncoding("utf8"), "data");
    socket.destroy();
    assert.match(String(answer), /^HTTP\/1\.1 403 /, text);
  }
  await restart(["127.0.0.2"]);
  assert.equal((await send("/", { host: "127.0.0.2:4680" })).status, 200);
});

test("without a login, a website whose name points to this computer gets nothing", async () => {
  // DNS rebinding: for the browser, the origin and the host are the same.
  const headers = { host: `evil.example:${port}`, origin: `http://evil.example:${port}`, "sec-fetch-site": "same-origin" };
  assert.deepEqual(await statusOfAll(headers), refused());
  // An older browser does not send the third one, and a GET has no origin.
  assert.deepEqual(await statusOfAll({ host: headers.host, origin: headers.origin }), refused());
  assert.equal((await send("/api/proposals", { host: headers.host })).status, 403);
});

test("without a login, a page of another site or another port gets nothing", async () => {
  for (const [site, origin] of [["cross-site", "http://evil.example"], ["same-site", "http://127.0.0.1:3000"], ["cross-site", "null"]] as const) {
    assert.deepEqual(await statusOfAll({ origin, "sec-fetch-site": site }), refused(), site);
    // An older browser.
    assert.deepEqual(await statusOfAll({ origin }), refused(), origin);
  }
  // An image or a script of another site has no origin.
  for (const site of ["cross-site", "same-site"]) assert.deepEqual(await statusOfAll({ "sec-fetch-site": site }), refused(), site);
  // Not from a browser: reading works, but each change needs the origin of the page.
  assert.deepEqual(await statusOfAll({}), { ...refused(200), sound: 204, file: 404, action: 403, upload: 403, terminal: 403 });
});

test("without a login, a link of another site opens the page, but only in its own window and only the page", async () => {
  const page = await send("/", LINK);
  assert.equal(page.status, 200);
  assert.equal(page.headers["cross-origin-opener-policy"], "same-origin");
  for (const dest of ["iframe", "frame", "embed", "object", "empty", "image"]) assert.equal((await send("/", { ...LINK, "sec-fetch-dest": dest })).status, 403, dest);
  for (const path of ["/api/proposals", "/api/events", "/files/web/t/a.html"]) assert.equal((await send(path, LINK)).status, 403, path);
  assert.equal((await send("/", LINK, { method: "POST" })).status, 403);
  // An address, a bookmark, or a link in the app of Slack.
  assert.equal((await send("/", { ...LINK, "sec-fetch-site": "none" })).status, 200);
});

test("no other site can show or load an answer, with and without a login", async () => {
  const paths = ["/", "/login", "/style.css", "/icon.svg", "/app/main.js", "/api/proposals", "/api/events", "/api/avatar?domain=web", "/api/none", "/files/web/t/none"];
  const saved = await send("/api/upload?session=web/t&name=a.txt", own(), { method: "POST", body: "text" });
  paths.push(`/files/web/t/${JSON.parse(saved.body).file}`);
  const check = async (headers: Record<string, string>) => {
    for (const path of paths) {
      const answer = await send(path, headers);
      assert.match(String(answer.headers["content-security-policy"]), /frame-ancestors 'none'/, path);
      assert.equal(answer.headers["cross-origin-resource-policy"], "same-origin", path);
      assert.equal(answer.headers["access-control-allow-origin"], undefined, path);
    }
  };
  await check({});
  await check({ host: "evil.example" });
  addToken();
  await check({});
  await check({ cookie: cookieFor(TOKEN) });
});

test("a token that appears switches the login on from the next request", async () => {
  assert.equal((await send("/api/proposals")).status, 200);
  addToken();
  assert.equal((await send("/api/proposals")).status, 401);
  assert.deepEqual([(await send("/")).headers.location, (await act(own())).status, await openTerminal(own())], ["/login", 401, 403]);
  assert.deepEqual(await statusOfAll({ ...own(), cookie: cookieFor(TOKEN) }), { ...refused(200), sound: 204, file: 404, terminal: 101 });
});

test("a token file that goes away never opens a page that had a login", async () => {
  const everything = async () => {
    for (const headers of [own(), { ...own(), cookie: cookieFor(TOKEN) }]) {
      assert.deepEqual(await statusOfAll(headers), { ...refused(400), terminal: 403 });
    }
    assert.match((await send("/")).body, /the web token is missing, and the page had a login before/);
  };
  addToken();
  await restart();
  assert.equal((await send("/")).status, 303);
  rmSync(tokenFile);
  await everything();
  // The page started without a login, and has seen a token since.
  await restart();
  assert.equal((await send("/")).status, 200);
  addToken();
  assert.equal((await send("/")).status, 303);
  rmSync(tokenFile);
  await everything();
  // The same with a file that was wrong.
  await restart();
  addToken("short");
  assert.equal((await send("/")).status, 400);
  rmSync(tokenFile);
  await everything();
  // Only a restart switches the login off.
  await restart();
  assert.equal((await send("/")).status, 200);
});

test("the server itself refuses an address for other computers without a token", async () => {
  await restart(["127.0.0.1", "100.64.0.7"]);
  assert.deepEqual(await statusOfAll(own()), { ...refused(400), terminal: 403 });
  addToken();
  assert.equal((await send("/", { cookie: cookieFor(TOKEN) })).status, 200);
});

test("orc web does not start without a token if another computer could reach it, or if the config names a file", async () => {
  f.bind = ["127.0.0.1", "100.64.0.7"];
  await assert.rejects(f.run(runWeb), /the page has no login, .* 100\.64\.0\.7 .*make web-token/);
  const config = { ...f.config, web: { ...f.config.web, bind: ["127.0.0.1"], tokenFile: join(f.root, "none") } };
  await assert.rejects(runWeb([], { config, tmux: f.tmux, env: f.env, print: () => {}, warn: () => {} }), /the web token is missing: there is no file .*none.*make web-token/);
});

test("an installation from before keeps its token, its cookies and its names", async () => {
  addToken();
  await restart(["127.0.0.1", "100.64.0.7"]);
  // The cookie of an older version: the token alone signs it.
  const cookie = cookieFor(TOKEN);
  for (const host of ["127.0.0.1:4680", "100.64.0.7:4680", "box.tail1234.ts.net:4680"]) {
    assert.equal((await send("/", { host, cookie })).status, 200, host);
    assert.equal((await act({ host, cookie, origin: `http://${host}` })).status, 200, host);
    assert.equal(await openTerminal({ host, cookie, origin: `http://${host}` }), 101, host);
  }
  assert.equal((await send("/", { cookie, ...LINK })).status, 200);
  assert.ok(!existsSync(join(f.home, "web-key")), "nothing new is written");
});

const logIn = (token: string, { from = "127.0.0.1", headers = {} }: { from?: string; headers?: Record<string, string> } = {}) =>
  send("/login", { "content-type": "application/x-www-form-urlencoded", ...headers }, { method: "POST", body: String(new URLSearchParams({ token })), from });

test("a short password logs in, and its cookie does not tell if a guess is right", async () => {
  addToken("päss wörd");
  const { status, headers } = await logIn(" päss wörd ".normalize("NFD"));
  const cookie = headers["set-cookie"]?.[0]?.split(";")[0] ?? "";
  assert.equal(status, 303);
  assert.equal((await send("/api/proposals", { cookie })).status, 200);
  // Otherwise a program could sign a cookie with each word of a list, and no pause would slow it down.
  assert.equal((await send("/api/proposals", { cookie: cookieFor("päss wörd") })).status, 401);
  assert.equal(statSync(join(f.home, "web-key")).mode & 0o777, 0o600);
  await restart();
  assert.equal((await send("/api/proposals", { cookie })).status, 200, "a restart logs nobody out");
  assert.ok(isToken("é1234567", "e\u03011234567"));
});

test("a new token logs all browsers out, also if it is the same", async () => {
  writeToken({ tokenFile }, f.home, TOKEN);
  const secret = new Login({ tokenFile, bind: [] }, f.home).read() ?? "";
  assert.ok(isLoggedIn(secret, { headers: { cookie: cookieFor(secret) } }));
  assert.equal(statSync(tokenFile).mode & 0o777, 0o600);
  writeToken({ tokenFile }, f.home, TOKEN);
  assert.equal(readFileSync(tokenFile, "utf8"), `${TOKEN}\n`);
  assert.equal((await send("/api/proposals", { cookie: cookieFor(secret) })).status, 401);
});

test("parallel attempts to log in get one look in each pause, and the right password still comes through", async () => {
  const pause = 200;
  addToken();
  await restart(undefined, pause);
  const start = performance.now();
  let tried = 0;
  let isOver = false;
  // Each of these sends its next attempt as soon as it has an answer.
  const attack = Array.from({ length: 60 }, async (_, i) => {
    for (let n = 0; !isOver; n++) {
      const { headers } = await logIn(`wrong-${i}-${n}`).catch(() => ({ headers: {} as IncomingHttpHeaders }));
      if (headers.location === "/login?wrong") tried++;
    }
  });
  await sleep(pause / 2);
  for (const from of ["127.0.0.1", "127.0.0.2", "127.0.0.1", "127.0.0.1"]) {
    const before = performance.now();
    const { headers } = await logIn(TOKEN, { from });
    assert.equal(headers.location, "/");
    assert.ok(performance.now() - before < 4 * pause, `${performance.now() - before} ms`);
  }
  const looks = (performance.now() - start) / pause + 1;
  assert.ok(tried >= 1 && tried <= looks, `${tried} attempts, and at most ${looks}`);
  // The pages do not wait.
  const page = performance.now();
  assert.equal((await send("/api/proposals", { cookie: cookieFor(TOKEN) })).status, 200);
  assert.ok(performance.now() - page < 500);
  isOver = true;
  web.stop();
  await Promise.all(attack);
});

test("other computers take turns, and too many attempts of one make place for new ones", async () => {
  addToken();
  const login = new Login({ tokenFile, bind: ["127.0.0.1", "100.64.0.7"] }, f.home, 200);
  const response = () => ({ closed: false, once: () => {} }) as never;
  assert.deepEqual(await login.check("wrong", "100.64.0.9", response()), { problem: "wrong" });
  const attack = Array.from({ length: 101 }, (_, i) => login.check(`wrong-${i}`, "100.64.0.9", response()));
  assert.deepEqual(await attack[0], { problem: "busy" });
  const before = performance.now();
  assert.ok("cookie" in (await login.check(TOKEN, "100.64.0.8", response())));
  assert.ok(performance.now() - before < 500, `${performance.now() - before} ms`);
});

test("a website cannot take the time for the attempts of the user", async () => {
  addToken();
  for (const site of ["cross-site", "same-site"]) assert.equal((await logIn("wrong", { headers: { origin: "null", "sec-fetch-site": site } })).status, 403);
  const before = performance.now();
  // A browser sends the origin "null" with this form, because the page has the policy "no-referrer".
  assert.equal((await logIn(TOKEN, { headers: { origin: "null", "sec-fetch-site": "same-origin" } })).headers.location, "/");
  assert.ok(performance.now() - before < 500);
  assert.match((await send("/login?busy")).body, /Too many attempts at the same time\. Try again\./);
});
