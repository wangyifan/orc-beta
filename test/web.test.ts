import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import { boardFile } from "../src/board.ts";
import { runPost } from "../src/board-command.ts";
import { loadConfig } from "../src/config.ts";
import { runConfig } from "../src/config-command.ts";
import { readControl } from "../src/control.ts";
import { recordConfig } from "../src/history.ts";
import { runLead } from "../src/lead.ts";
import { putMessage, readMessages, removeMessage } from "../src/mailbox.ts";
import { runNew } from "../src/new.ts";
import { runLs } from "../src/sessions.ts";
import { type Activity, sessionFiles, updateActivity } from "../src/state.ts";
import type { ConfigDraftView, ConfigNews, HandoffView, Overview, RowsView, SessionView } from "../src/web/api.ts";
import { findAsset } from "../src/web/assets.ts";
import { isLoggedIn, loginCookie, readToken } from "../src/web/auth.ts";
import type { Avatars } from "../src/web/avatar.ts";
import { runWeb } from "../src/web/command.ts";
import { Live, updatePages } from "../src/web/live.ts";
import { Login } from "../src/web/login.ts";
import { orderFile } from "../src/web/order.ts";
import { createWebServer, type WebServer } from "../src/web/server.ts";
import { type Terminal, Tmux } from "../src/tmux.ts";
import { accountScreen } from "./fake-account.ts";
import { FakeField } from "./fake-field.ts";
import { FakeTui } from "./fake-tui.ts";
import { Fixture } from "./fixture.ts";

const TOKEN = "a-long-test-token";

let f: Fixture;
let web: WebServer;
let url: string;
let cookie: string;
const log: string[] = [];

beforeEach(async () => {
  f = new Fixture();
  log.length = 0;
  // The server reads the config from the files for each request.
  mkdirSync(join(f.home, "domains"), { recursive: true });
  writeFileSync(join(f.home, "config.yaml"), "max_workers_total: 4\n");
  writeFileSync(join(f.home, "domains/web.yaml"), `name: web\nrepos: {app: ${f.repo}}\nmax_workers: 2\n`);
  writeFileSync(join(f.home, "web-token"), `${TOKEN}\n`, { mode: 0o600 });
  await f.run(runLead, "start", "web");
  await f.startWorker();
  await start();
  cookie = loginCookie(TOKEN).split(";")[0] ?? "";
});

afterEach(() => {
  web.stop();
  f.dispose();
});

async function start(): Promise<void> {
  web = createWebServer({ home: f.home, web: loadConfig(f.home).web, login: new Login(loadConfig(f.home).web, f.home), tmux: f.tmux, env: f.env, account: f.account, log: (line) => log.push(line) });
  await once(web.server.listen(0, "127.0.0.1"), "listening");
  url = `http://127.0.0.1:${(web.server.address() as AddressInfo).port}`;
}


const get = (path: string, headers: Record<string, string> = { cookie }) => fetch(url + path, { headers, redirect: "manual" });

async function act(name: string, input: unknown, headers: Record<string, string> = { cookie, origin: url }): Promise<[number, unknown]> {
  const response = await fetch(`${url}/api/${name}`, { method: "POST", headers, body: JSON.stringify(input) });
  return [response.status, await response.json()];
}

/** Reads the stream of the page until the condition is true. */
async function untilOverview(accept: (overview: Overview) => boolean): Promise<Overview> {
  const response = await get("/api/events");
  let text = "";
  for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
    text += chunk;
    const events = text.split("\n\n").slice(0, -1);
    for (const event of events) {
      if (!event.startsWith("event: overview")) continue;
      const overview: Overview = JSON.parse(event.slice(event.indexOf("data: ") + 6));
      if (accept(overview)) return overview;
    }
  }
  throw new Error("the stream has ended");
}

const worker = ({ domains }: Overview): SessionView | undefined => domains[0]?.workers.find(({ name }) => name === "t");

/** The path and the content of every file of orc. */
function snapshot(): string {
  const files = readdirSync(f.home, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  const hash = createHash("sha256");
  for (const path of files.map((file) => join(file.parentPath, file.name)).sort()) hash.update(path).update(readFileSync(path));
  return hash.digest("hex");
}

test("refuses each request without a login", async () => {
  for (const headers of [{}, { cookie: "orc_login=9999999999.x" }, { cookie: loginCookie("another-long-token").split(";")[0]! }]) {
    const page = await get("/", headers as Record<string, string>);
    assert.deepEqual([page.status, page.headers.get("location")], [303, "/login"]);
    for (const path of ["/app/main.js", "/anything"]) assert.equal((await get(path, headers as Record<string, string>)).status, 303);
    for (const path of ["/api/events", "/api/proposals", "/api/none"]) assert.equal((await get(path, headers as Record<string, string>)).status, 401);
    assert.equal((await act("rm", { session: "web/t" }, { ...(headers as Record<string, string>), origin: url }))[0], 401);
  }
  assert.ok(existsSync(f.worktree("t")));
});

test("the token gives a login that needs no list on the server and ends after 30 days", async () => {
  const logIn = (token: string) => fetch(`${url}/login`, { method: "POST", body: new URLSearchParams({ token }), redirect: "manual" });
  const wrong = await logIn("wrong");
  assert.deepEqual([wrong.headers.get("location"), wrong.headers.get("set-cookie")], ["/login?wrong", null]);
  const right = await logIn(TOKEN);
  const [value = "", ...flags] = (right.headers.get("set-cookie") ?? "").split("; ");
  assert.deepEqual(flags, ["Path=/", "Max-Age=2592000", "HttpOnly", "SameSite=Lax"]);
  assert.equal((await get("/", { cookie: `other=1; ${value}` })).status, 200);
  const request = { headers: { cookie: value } };
  const day = 24 * 3600 * 1000;
  assert.deepEqual([isLoggedIn(TOKEN, request, Date.now() + 29 * day), isLoggedIn(TOKEN, request, Date.now() + 31 * day)], [true, false]);
});

test("the login page says that the password was wrong, and shows nothing of the request", async () => {
  const text = "This password is wrong.";
  const [clean, wrong] = [await get("/login", {}), await get("/login?wrong=%3Cb%3Esecret", {})];
  const [before, after] = [await clean.text(), await wrong.text()];
  assert.ok(!before.includes(text));
  assert.equal(after, before.replace(" hidden></p>", `>${text}</p>`));
  assert.match(after, /<p id="wrong" class="failed" role="alert">/);
  assert.doesNotMatch(after, /secret|<script/);
  // Otherwise the browser could show the page that it has from before.
  assert.notEqual(clean.headers.get("etag"), wrong.headers.get("etag"));
});

test("a token file must be private and long", () => {
  const file = join(f.home, "web-token");
  const read = (bind = ["127.0.0.1"], tokenFile = file) => readToken({ tokenFile, bind }, f.home);
  assert.equal(read(), TOKEN);
  chmodSync(file, 0o644);
  assert.throws(() => read(), /other users can read the web token/);
  chmodSync(file, 0o600);
  for (const text of ["", "\n", "7-chars\n"]) {
    writeFileSync(file, text);
    assert.throws(() => read(), /at least 8 characters/);
  }
  writeFileSync(file, "8--chars\n");
  assert.equal(read(), "8--chars");
});

test("only the default file can be missing, and only if no other computer can reach the page", () => {
  const file = join(f.home, "web-token");
  const read = (bind: string[], tokenFile = file) => readToken({ tokenFile, bind }, f.home);
  rmSync(file);
  for (const bind of [["127.0.0.1"], ["::1"], ["127.0.0.2", "127.0.0.1"]]) assert.equal(read(bind), undefined);
  for (const address of ["100.64.0.7", "fd7a:115c:a1e0::1", "::ffff:100.64.0.7"]) {
    assert.throws(() => read(["127.0.0.1", address]), new RegExp(`the page has no login, and other computers can reach the address ${address} .*make web-token`));
  }
  assert.throws(() => read(["127.0.0.1"], join(f.home, "none")), /the web token is missing: there is no file .*\/none\. Run "make web-token"/);
  // For example a link to a disk that is not there.
  symlinkSync(join(f.root, "gone"), file);
  assert.throws(() => read(["127.0.0.1"]), /the web token is missing/);
});

test("an action needs the origin of the page, because other programs on the host get the same cookie", async () => {
  for (const origin of ["http://127.0.0.1:3000", "null", undefined]) {
    const headers: Record<string, string> = origin === undefined ? { cookie } : { cookie, origin };
    assert.equal((await act("rm", { session: "web/t" }, headers))[0], 403);
  }
  assert.ok(existsSync(f.worktree("t")));
});

test("a WebSocket with a path that is no address does not end the server", async () => {
  // A script of any website can open this one, and it needs no login for it.
  const socket = new WebSocket(`${url.replace("http", "ws")}//`, { headers: { origin: "http://evil.example" }, handshakeTimeout: 2_000 });
  const [error] = (await once(socket, "error")) as [Error];
  assert.match(error.message, /403/);
  assert.equal((await get("/")).status, 200);
});

test("the page gets the hash of its files, and hears before all else if it fits to the server", async () => {
  const page = await get("/");
  const [, own = ""] = /<meta name="build" content="([0-9a-f]{16})" \/>/.exec(await page.text()) ?? [];
  assert.notEqual(own, "");
  // An answer "not modified" would leave an old hash in the page.
  assert.match(page.headers.get("etag") ?? "", /^"[\w-]{43}"$/);
  const stream = await get(`/api/events?build=${own}`);
  for await (const chunk of stream.body!.pipeThrough(new TextDecoderStream())) {
    assert.match(chunk, /^event: build\ndata: "/);
    break;
  }
});

test("the page has a policy against scripts from other places", async () => {
  const page = await get("/");
  assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'none'; script-src 'self'/);
  const again = await get("/style.css", { cookie, "if-none-match": (await get("/style.css")).headers.get("etag") ?? "" });
  assert.equal(again.status, 304);
  for (const path of ["/app/../package.json", "/app/%2e%2e%2fcli.js", "/web-token"]) assert.equal((await get(path)).status, 404);
});

/** A WAV file with a short tone. */
function wav(samples = 800): Buffer {
  const content = Buffer.alloc(44 + 2 * samples);
  content.write("RIFF");
  content.writeUInt32LE(36 + 2 * samples, 4);
  content.write("WAVEfmt ", 8);
  content.writeUInt32LE(16, 16);
  for (const [i, value] of [1, 1].entries()) content.writeUInt16LE(value, 20 + 2 * i);
  for (const [i, value] of [8_000, 16_000].entries()) content.writeUInt32LE(value, 24 + 4 * i);
  for (const [i, value] of [2, 16].entries()) content.writeUInt16LE(value, 32 + 2 * i);
  content.write("data", 36);
  content.writeUInt32LE(2 * samples, 40);
  for (let i = 0; i < samples; i++) content.writeInt16LE(Math.round(8_000 * Math.sin(i / 3)), 44 + 2 * i);
  return content;
}

const setSounds = (sounds: Record<string, string>) =>
  writeFileSync(join(f.home, "config.yaml"), `max_workers_total: 4\nweb: {sounds: ${JSON.stringify(sounds)}}\n`);
const getSound = (name: string) => get(`/api/sound?name=${name}`);

test("the page gets the sound file of each event, and a new file at the same path", async () => {
  const [question, done] = [join(f.root, "question.wav"), join(f.root, "done.wav")];
  for (const name of ["question", "done"]) assert.equal((await getSound(name)).status, 204);
  writeFileSync(done, wav(300));
  setSounds({ question, done });
  for (const content of [wav(), wav(400)]) {
    writeFileSync(question, content);
    const response = await getSound("question");
    assert.deepEqual([response.status, response.headers.get("content-type"), response.headers.get("cache-control")], [200, "audio/wav", "no-store"]);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), content);
    assert.deepEqual(Buffer.from(await (await getSound("done")).arrayBuffer()), wav(300));
  }
  setSounds({ done });
  assert.deepEqual([(await getSound("question")).status, (await getSound("done")).status], [204, 200]);
});

/** A small PNG: one pixel, with the text in the last chunk to make different files. */
const png = (text = "") =>
  Buffer.concat([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"), Buffer.from(text)]);
const setAvatar = (line: string) => writeFileSync(join(f.home, "domains/web.yaml"), `name: web\nrepos: {app: ${f.repo}}\nmax_workers: 2\n${line}\n`);
const versionOf = async () => (await untilOverview(() => true)).domains[0]?.avatar;

test("the overview has the version of a picture, and the browser can keep that version", async () => {
  setAvatar("avatar: none");
  assert.equal(await versionOf(), undefined);
  assert.equal((await get("/api/avatar?domain=web")).status, 404);
  const file = join(f.root, "robot.png");
  setAvatar(`avatar: ${file}`);
  const versions: (string | undefined)[] = [];
  // Two files with the same size and the same time.
  for (const content of [png("a"), png("b")]) {
    writeFileSync(file, content);
    utimesSync(file, 1, 1);
    const version = await versionOf();
    versions.push(version);
    const response = await get(`/api/avatar?domain=web&version=${version}`);
    const headers = ["content-type", "x-content-type-options", "cross-origin-resource-policy", "cache-control"].map((name) => response.headers.get(name));
    assert.deepEqual([response.status, ...headers], [200, "image/png", "nosniff", "same-origin", "private, max-age=86400, immutable"]);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), content);
  }
  assert.ok(versions[0] && versions[1] && versions[0] !== versions[1]);
  // An old page can ask for the old version. The browser must not keep the new picture for it.
  assert.equal((await get(`/api/avatar?domain=web&version=${versions[0]}`)).headers.get("cache-control"), "no-store");
  setAvatar("avatar: none");
  assert.equal(await versionOf(), undefined);
});

test("a lead without a picture gets a robot of orc with its color, and `avatar` can name another one, a flower or a bird", async () => {
  const look = async () => {
    const { avatar, avatarColor } = (await untilOverview(() => true)).domains[0]!;
    const response = await get(`/api/avatar?domain=web&version=${avatar}`);
    assert.deepEqual([response.status, response.headers.get("content-type")], [200, "image/webp"]);
    assert.match(response.headers.get("cache-control") ?? "", /immutable/);
    return { content: Buffer.from(await response.arrayBuffer()), color: avatarColor };
  };
  const picture = (name: string, set = "robots") => readFileSync(join(import.meta.dirname, `../web/${set}/${name}.webp`));
  assert.deepEqual(await look(), { content: picture("builder"), color: "#34536a" });
  setAvatar("avatar: locksmith");
  assert.deepEqual(await look(), { content: picture("locksmith"), color: "#524393" });
  setAvatar('avatar: locksmith\navatar_color: "#000000"');
  assert.equal((await look()).color, "#000000");
  setAvatar("avatar: tiger-lily");
  assert.deepEqual(await look(), { content: picture("tiger-lily", "flowers"), color: "#f57b25" });
  setAvatar("avatar: owl");
  assert.deepEqual(await look(), { content: picture("owl", "birds"), color: "#c7955c" });
  for (const name of ["tiger-lily", "owl"]) {
    setAvatar(`avatar: ${name}\navatar_color: "#000000"`);
    assert.equal((await look()).color, "#000000");
  }
  setAvatar("");
  web.stop();
  await start();
  assert.deepEqual(await look(), { content: picture("builder"), color: "#34536a" });
  assert.deepEqual(log, []);
});

test("the overview has the color of a lead, and a change needs no restart", async () => {
  const colorOf = async () => (await untilOverview(() => true)).domains[0]?.avatarColor;
  setAvatar(`avatar: ${join(f.root, "robot.png")}`);
  assert.equal(await colorOf(), undefined);
  for (const color of ["#b4893b", "#34536a"]) {
    setAvatar(`avatar_color: "${color}"`);
    assert.equal(await colorOf(), color);
  }
});

test("the overview has the display name, a change needs no restart, and all ids stay", async () => {
  const look = async () => (await untilOverview(() => true)).domains[0]!;
  assert.equal("displayName" in (await look()), false);
  for (const name of ["Shop AI", "<b>网站</b>"]) {
    setAvatar(`display_name: ${name}`);
    const { displayName, name: id, lead, workers } = await look();
    assert.deepEqual([displayName, id, lead?.id, workers[0]?.id], [name, "web", "web/lead", "web/t"]);
  }
  setAvatar("");
  assert.equal("displayName" in (await look()), false);
});

test("a picture needs a login and the name of a domain, and never comes from a path in the request", async () => {
  const file = join(f.root, "robot.png");
  writeFileSync(file, png());
  setAvatar(`avatar: ${file}`);
  assert.equal((await get("/api/avatar?domain=web")).status, 200);
  assert.equal((await get("/api/avatar?domain=web", {})).status, 401);
  for (const query of ["", "?domain=", "?domain=shop", "?domain=toString", `?domain=${file}`, "?domain=../web", `?path=${file}`, "/web"]) {
    assert.equal((await get(`/api/avatar${query}`)).status, 404, query);
  }
  const other = await get(`/api/avatar?domain=web&path=${join(f.home, "web-token")}&avatar=${join(f.home, "web-token")}`);
  assert.deepEqual(Buffer.from(await other.arrayBuffer()), png());
});

test("finds the type of a picture in its content", async () => {
  // The name says SVG.
  const file = join(f.root, "robot.svg");
  setAvatar(`avatar: ${file}`);
  const types: [string, string][] = [
    ["RIFF\x04\0\0\0WEBPVP8 ", "image/webp"],
    ["\xff\xd8\xff\xe0\0\x10JFIF", "image/jpeg"],
    ["\x89PNG\r\n\x1a\n", "image/png"],
  ];
  for (const [start, type] of types) {
    writeFileSync(file, Buffer.from(start, "latin1"));
    assert.equal((await get("/api/avatar?domain=web")).headers.get("content-type"), type);
  }
});

test("a wrong picture leaves the letters, and the log says why one time", async () => {
  const file = join(f.root, "robot.webp");
  const problem = async (path = file) => {
    // With letters, the server forgets the last problem.
    setAvatar("avatar: none");
    await versionOf();
    log.length = 0;
    setAvatar(`avatar: ${path}`);
    for (let i = 0; i < 2; i++) {
      assert.equal(await versionOf(), undefined);
      const response = await get("/api/avatar?domain=web");
      // Only the log has the path.
      assert.deepEqual([response.status, await response.json()], [404, { error: "not found" }]);
    }
    assert.equal(log.length, 1);
    return log[0] ?? "";
  };
  assert.match(await problem(), /^warning: "avatar" in domains\/web\.yaml: \/.*robot\.webp does not exist\. The page shows letters for this lead\.$/);
  assert.match(await problem("robot.webp"), /must be an absolute path or start with ~\//);
  assert.match(await problem("5"), /must be an absolute path or start with ~\//);
  assert.match(await problem("locksmit"), /"none" or the name of a robot \(builder, scout, .*, miner\), a flower \(poppy, iris, .*, passionflower\) or a bird \(cardinal, kingfisher, .*, starling\)\. The page shows letters/);
  assert.match(await problem("popy"), /, a flower \(poppy, /);
  assert.match(await problem("owls"), /or a bird \(cardinal, /);
  assert.match(await problem(f.root), /is not a file/);
  for (const content of ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "GIF89a\0", "%PDF-1.7", ""]) {
    writeFileSync(file, content);
    assert.match(await problem(), /is not a WebP, PNG or JPEG file/);
  }
  writeFileSync(file, Buffer.concat([png(), Buffer.alloc(1024 * 1024)]));
  assert.match(await problem(), /is larger than 1 MB/);
  // The repair needs no restart.
  writeFileSync(file, png());
  assert.ok(await versionOf());
});

test("the page can ask only for the two sounds, and not for a path", async () => {
  writeFileSync(join(f.root, "ring.wav"), wav());
  setSounds({ question: join(f.root, "ring.wav") });
  for (const path of ["", "?name=", "?name=error", "?name=toString", `?name=${f.root}/ring.wav`, "?name=../web-token", "/question"]) {
    assert.equal((await get(`/api/sound${path}`)).status, 404, path);
  }
});

test("the sound files need a login", async () => {
  writeFileSync(join(f.root, "ring.wav"), wav());
  setSounds({ question: join(f.root, "ring.wav") });
  assert.equal((await get("/api/sound?name=question", {})).status, 401);
});

test("finds the type of a sound in its content", async () => {
  const file = join(f.root, "ring");
  setSounds({ done: file });
  const types: [string, string][] = [
    ["OggS\0\x02", "audio/ogg"],
    ["\0\0\0\x20ftypM4A \0\0", "audio/mp4"],
    ["ID3\x04", "audio/mpeg"],
    ["\xff\xfb\x90", "audio/mpeg"],
    ["\xff\xf1\x50", "audio/aac"],
  ];
  for (const [start, type] of types) {
    writeFileSync(file, Buffer.from(start, "latin1"));
    assert.equal((await getSound("done")).headers.get("content-type"), type);
  }
});

test("a wrong sound file gives a reason for the page and the log, and stops nothing", async () => {
  const [file, good] = [join(f.root, "ring.wav"), join(f.root, "good.wav")];
  writeFileSync(good, wav());
  const problem = async (path = file) => {
    // The page asks for both sounds, and the other one still works.
    setSounds({ question: good, done: path });
    log.length = 0;
    const responses = [await getSound("done"), await getSound("question"), await getSound("done")];
    assert.deepEqual(responses.map(({ status }) => status), [404, 200, 404]);
    const { error } = (await responses[0]!.json()) as { error: string };
    assert.match(error, /^"web\.sounds\.done" in config\.yaml: /);
    // One line in the log for the same problem.
    assert.deepEqual(log, [`warning: ${error}. The page uses its own sound for it.`]);
    return error;
  };
  assert.match(await problem(), /ring\.wav does not exist$/);
  assert.match(await problem("ring.wav"), /must be an absolute path/);
  assert.match(await problem(f.root), /is not a file$/);
  for (const start of ["FORM\0\0\0\0AIFF", "FORM\0\0\0\0AIFC", "caff\0\x01"]) {
    writeFileSync(file, start);
    assert.match(await problem(), /Run "afconvert -f WAVE -d LEI16 in\.caf out\.wav" on macOS to convert it$/);
    // The same text again would give no new line in the log.
    await problem("ring.wav");
  }
  for (const content of ["", "a text", "\0\0\0\x20ftypheic", "\xff\xd8\xff\xe0"]) {
    writeFileSync(file, Buffer.from(content, "latin1"));
    assert.match(await problem(), /is not a WAV, MP3, M4A, AAC or OGG file$/);
    await problem("ring.wav");
  }
  writeFileSync(file, wav(1024 * 512));
  assert.match(await problem(), /is larger than 1 MB$/);
  assert.equal((await get("/")).status, 200);
  assert.equal((await untilOverview(() => true)).domains.length, 1);
});

test("the font of the terminal needs a login", async () => {
  for (const name of ["regular", "bold", "italic", "bolditalic"]) {
    const path = `/fonts/hack-${name}.woff2`;
    const font = await get(path);
    assert.deepEqual([font.status, font.headers.get("content-type")], [200, "font/woff2"]);
    assert.equal(Buffer.from(await font.arrayBuffer()).toString("latin1", 0, 4), "wOF2");
    const refused = await get(path, {});
    assert.deepEqual([refused.status, refused.headers.get("location")], [303, "/login"]);
  }
});

/**
 * The pages look at the files once a second. In a test that waits for it, this second takes 20 ms. Returns the number of
 * these pauses. A pause with another length stays real, so a slower page still comes too late.
 */
function shortenTicks(t: TestContext): () => number {
  let ticks = 0;
  const { setTimeout } = globalThis;
  t.mock.method(globalThis, "setTimeout", (run: () => void, ms: number) => {
    if (ms !== 1_000) return setTimeout(run, ms);
    ticks++;
    return setTimeout(run, 20);
  });
  return () => ticks;
}

test("a change of the status reaches the page within two seconds", async (t) => {
  const ticks = shortenTicks(t);
  const change = setTimeout(() => updateActivity(sessionFiles(f.home, "web", "t").state, { status: "working", tool: "Bash" }), 100);
  const begin = Date.now();
  const overview = await untilOverview((overview) => worker(overview)?.status === "working");
  clearTimeout(change);
  assert.ok(Date.now() - begin < 2_000 && ticks() > 0);
  const { lead, workers, avatar, avatarColor, ...domain } = overview.domains[0]!;
  assert.ok(avatar && avatarColor);
  assert.deepEqual(domain, { name: "web", maxWorkers: 2, mail: 0 });
  assert.equal(lead?.id, "web/lead");
  const { changed, ...view } = workers[0]!;
  assert.deepEqual(view, { id: "web/t", name: "t", role: "worker", status: "working", tool: "Bash", repo: "app", branch: "orc/web/t", user: false, held: 0 });
});

test("the name from /rename reaches the page within two seconds, and stays after a restart", async (t) => {
  const ticks = shortenTicks(t);
  const file = f.writeTranscript("t", "a", [{ type: "user", message: { content: "q" } }]);
  assert.equal(worker(await untilOverview(() => true))?.title, undefined);
  setTimeout(() => appendFileSync(file, `${JSON.stringify({ type: "custom-title", customTitle: "修复 <b>登录</b>" })}\n`), 200);
  const begin = Date.now();
  const view = worker(await untilOverview((overview) => worker(overview)?.title !== undefined));
  assert.ok(Date.now() - begin < 2_200 && ticks() > 0);
  assert.deepEqual([view?.id, view?.name, view?.title, view?.branch], ["web/t", "t", "修复 <b>登录</b>", "orc/web/t"]);
  web.stop();
  await start();
  assert.equal(worker(await untilOverview(() => true))?.title, "修复 <b>登录</b>");
});

test("the page shows a problem of the config, and the correct state after the repair", async () => {
  writeFileSync(join(f.home, "config.yaml"), "x: 1\n");
  const response = await get("/api/events");
  const { value } = await response.body!.getReader().read();
  assert.match(new TextDecoder().decode(value), /^event: problem\ndata: "invalid config/);
  writeFileSync(join(f.home, "config.yaml"), "max_workers_total: 4\n");
  await untilOverview((overview) => worker(overview) !== undefined);
});

test("a restart of the server changes nothing", async () => {
  putMessage(f.home, "web", "lead", { from: "user", body: "hi" });
  updateActivity(sessionFiles(f.home, "web", "t").state, { status: "done", message: "ok" });
  const first = await untilOverview(() => true);
  // The first look has saved the robot of the lead.
  const before = snapshot();
  await get("/api/mail?domain=web");
  web.stop();
  await start();
  assert.deepEqual(await untilOverview(() => true), first);
  assert.deepEqual([first.domains[0]?.mail, worker(first)?.message], [1, "ok"]);
  assert.equal(snapshot(), before);
  assert.deepEqual(f.sessions["orc-web"], ["lead", "t"]);
});

test("the actions run the orc commands and return what they print", async () => {
  await f.run(runNew, "web", "b");
  const [status, removed] = await act("rm", { session: "web/b" });
  assert.deepEqual([status, removed], [200, { output: ["removed web/b (branch orc/web/b deleted)"] }]);
  await act("mail", { domain: "web", subject: "", text: "hello" });
  assert.deepEqual(await (await get("/api/mail?domain=web")).json().then((mail) => mail.map(({ from, body }: { from: string; body: string }) => [from, body])), [["user", "hello"]]);
  assert.equal(readMessages(f.home, "web", "lead").length, 1);
  f.tui = new FakeTui();
  f.writeTranscript("t", "a", [{ type: "user", message: { content: "q" } }]);
  // Not a file: "@" is only for the command line.
  assert.deepEqual(await act("send", { session: "web/t", text: "@src/a.ts look\n" }), [200, { output: ["sent to web/t"] }]);
  assert.deepEqual(f.pasted, ["[from: user] @src/a.ts look"]);
  assert.deepEqual(await act("interrupt", { session: "web/t" }), [200, { output: ["no turn runs in web/t, so there is nothing to stop"] }]);
  assert.deepEqual(await act("release", { session: "web/t" }).then(([, result]) => (result as { output: string[] }).output[0]), "released web/t to its lead");
});

test("a session that waits for the user has its dialog, and the answer names it", async () => {
  let shown = readFileSync(join(import.meta.dirname, "screens/bash.txt"), "utf8");
  const keys: string[] = [];
  f.tui = {
    tmux: new Tmux(async ([, , ...args]) => {
      if (args.includes("send-keys")) {
        keys.push(args.at(-1) ?? "");
        shown = "";
      }
      return { code: 0, stdout: args[0] === "capture-pane" ? shown : "", stderr: "" };
    }),
  };
  updateActivity(sessionFiles(f.home, "web", "t").state, { status: "waiting", reason: "permission", message: "Bash: curl" });
  const view = worker(await untilOverview((overview) => worker(overview)?.dialog !== undefined));
  assert.deepEqual([view?.dialog?.options.length, view?.dialog?.cut], [4, false]);
  assert.equal((await act("approve", { session: "web/t", choice: "1", dialog: "old" }))[0], 400);
  assert.equal((await act("approve", { session: "web/t", choice: "1" }))[0], 400);
  assert.deepEqual(keys, []);
  assert.deepEqual(await act("approve", { session: "web/t", choice: "1", dialog: view?.dialog?.id }), [200, { output: ["answered web/t"] }]);
  assert.deepEqual(keys, ["1"]);
});

test("the page answers with a text of the user, also if it starts with @", async () => {
  const field = new FakeField(`${"─".repeat(40)}\n❯\u00a0\n${"─".repeat(40)}\n`);
  f.tui = field;
  updateActivity(sessionFiles(f.home, "web", "t").state, { status: "waiting", reason: "permission", message: "Approve the plan" });
  const { id: dialog, options } = worker(await untilOverview((overview) => worker(overview)?.dialog !== undefined))?.dialog ?? {};
  assert.deepEqual(options?.map(({ typed }) => typed), [undefined, undefined, true]);
  assert.equal((await act("approve", { session: "web/t", choice: "3", dialog, text: "" }))[0], 400);
  assert.equal((await act("approve", { session: "web/t", choice: "3", dialog: "old", text: "x" }))[0], 400);
  assert.deepEqual([field.keys, field.sent], [[], []]);
  assert.deepEqual(await act("approve", { session: "web/t", choice: "3", dialog, text: "@a.txt\r\nmore\n" }), [200, { output: ["answered web/t"] }]);
  assert.deepEqual(field.sent, ["3: @a.txt\nmore"]);
});

test("a question that no hook reports reaches the page, and goes away again", async () => {
  const tui = new FakeTui();
  f.tui = tui;
  updateActivity(sessionFiles(f.home, "web", "t").state, { status: "done", message: "ok" });
  tui.dialog = accountScreen();
  const asks = worker(await untilOverview((overview) => worker(overview)?.dialog !== undefined));
  assert.deepEqual([asks?.status, asks?.reason, asks?.changed, asks?.dialog?.options.length], ["waiting", "input", undefined, 4]);
  tui.dialog = undefined;
  const { status, result, changed } = worker(await untilOverview(() => true)) ?? {};
  assert.deepEqual([status, result], ["done", asks?.result], "the page knows the result also during the question");
  assert.deepEqual([result?.message, typeof result?.time, changed !== undefined], ["ok", "string", true]);
});

test("after an action, the pages of all addresses get the change at once", async () => {
  const other = createWebServer({ home: f.home, web: loadConfig(f.home).web, login: new Login(loadConfig(f.home).web, f.home), tmux: f.tmux, env: f.env, account: f.account, log: (line) => log.push(line) });
  await once(other.server.listen(0, "127.0.0.1"), "listening");
  const addresses = [url, `http://127.0.0.1:${(other.server.address() as AddressInfo).port}`];
  try {
    const pages = await Promise.all(addresses.map(async (address) => {
      const reader = (await fetch(`${address}/api/events`, { headers: { cookie } })).body!.pipeThrough(new TextDecoderStream()).getReader();
      let text = "";
      while (!text.includes("event: problem")) text += (await reader.read()).value ?? "";
      return reader;
    }));
    const start = Date.now();
    await act("mail", { domain: "web", text: "hi" });
    for (const reader of pages) {
      assert.match((await reader.read()).value ?? "", /"mail":1/);
      await reader.cancel();
    }
    // Without the action, the next look would come after 1 s.
    assert.ok(Date.now() - start < 700, `${Date.now() - start} ms`);
  } finally {
    other.stop();
  }
});

/** Adds domains, and returns the names in the order of the page. */
function addDomains(...names: string[]): () => Promise<string[]> {
  for (const name of names) writeFileSync(join(f.home, `domains/${name}.yaml`), `name: ${name}\nrepos: {app: ${f.repo}}\nmax_workers: 2\n`);
  return async () => (await untilOverview(() => true)).domains.map(({ name }) => name);
}

test("the page saves the order of the leads for all devices, and `orc ls` keeps its own", async () => {
  const names = addDomains("ai", "bi");
  assert.deepEqual(await names(), ["ai", "bi", "web"]);
  const before = await f.run(runLs);
  assert.deepEqual(await act("order", { domains: ["web", "ai", "bi"] }), [200, { output: [] }]);
  assert.deepEqual(await names(), ["web", "ai", "bi"]);
  addDomains("aa");
  assert.deepEqual(await names(), ["web", "ai", "bi", "aa"], "a new domain is the last one");
  rmSync(join(f.home, "domains/ai.yaml"));
  assert.deepEqual(await names(), ["web", "bi", "aa"], "a name without a domain does no harm");
  assert.equal(await f.run(runLs), before);
});

test("without a correct file, the leads have the order of the config", async () => {
  const names = addDomains("ai", "bi");
  for (const content of ["", "{", "null", '"web"', "{}", "[1, null]"]) {
    writeFileSync(orderFile(f.home), content);
    assert.deepEqual(await names(), ["ai", "bi", "web"], content);
  }
  writeFileSync(orderFile(f.home), '[7, "web", {}]');
  assert.deepEqual(await names(), ["web", "ai", "bi"]);
  rmSync(orderFile(f.home));
  mkdirSync(orderFile(f.home));
  assert.deepEqual(await names(), ["ai", "bi", "web"]);
  assert.equal((await act("order", { domains: ["web"] }))[0], 400, "a write that fails reaches the page");
  assert.deepEqual(log, []);
});

test("an order needs the login and the origin of the page, and only domains that exist", async () => {
  addDomains("ai");
  const order = { domains: ["web", "ai"] };
  assert.equal((await act("order", order, { origin: url }))[0], 401);
  assert.equal((await act("order", order, { cookie, origin: "http://127.0.0.1:3000" }))[0], 403);
  for (const domains of [["web", "none"], ["../web"], ["__proto__"], ["web", "web"], [], undefined, "web", [1]]) {
    assert.equal((await act("order", { domains }))[0], 400, JSON.stringify(domains));
  }
  assert.ok(!existsSync(orderFile(f.home)));
});

test("the order of the leads is no part of the config", async (t) => {
  setGitIdentity(t);
  const history = (...args: string[]) => f.git(f.root, "--git-dir", join(f.home, "config.git"), "--work-tree", f.home, ...args);
  await recordConfig(f.home, "first");
  const check = await f.run(runConfig, "check");
  await act("order", { domains: ["web"] });
  assert.equal(readFileSync(orderFile(f.home), "utf8"), '["web"]\n');
  assert.equal(await f.run(runConfig, "check"), check);
  await recordConfig(f.home, "second");
  assert.equal(history("log", "--format=%s"), "first");
  assert.doesNotMatch(history("ls-files"), /order/);
});

test("many actions in a short time lead to one more update, and never to two at the same time", async () => {
  const context = { config: loadConfig(f.home), tmux: f.tmux, env: f.env };
  let [looks, active, most] = [0, 0, 0];
  const avatars = {
    find: async () => {
      looks++;
      most = Math.max(most, ++active);
      await sleep(30);
      active--;
      return new Map();
    },
  };
  const live = new Live(() => context, avatars as unknown as Avatars, context.config.web, f.account);
  const response = Object.assign(new EventEmitter(), { writeHead: () => {}, write: () => true });
  live.add(response as unknown as ServerResponse);
  await sleep(50);
  assert.equal(looks, 1);
  for (let i = 0; i < 5; i++) updatePages();
  await sleep(10);
  // These come during the update.
  for (let i = 0; i < 5; i++) updatePages();
  await sleep(200);
  response.emit("close");
  assert.deepEqual([looks, most], [3, 1]);
});

test("the server has each module that the page shares with it", () => {
  const directory = join(import.meta.dirname, "../src/browser");
  const code = readdirSync(directory).map((name) => readFileSync(join(directory, name), "utf8")).join("\n");
  const shared = [...code.matchAll(/^import (?!type ).* from "\.\.(\/web\/[a-z]+)\.ts";$/gm)].map((match) => match[1]);
  assert.ok(shared.length >= 2);
  for (const path of shared) assert.ok(findAsset(`${path}.js`), path);
});

test("the page gets the chat of one session, and a reload shows the same", async () => {
  f.writeTranscript("t", "a", [{ type: "user", message: { content: "one" } }, { type: "user", message: { content: "two" } }]);
  const chat = async (query: string) => {
    const reader = (await get(`/api/events?${query}`)).body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (!text.includes("event: problem")) text += (await reader.read()).value ?? "";
    await reader.cancel();
    return /event: chat\ndata: (.*)\n/.exec(text)?.[1];
  };
  const first = await chat("session=web/t");
  assert.deepEqual(JSON.parse(first ?? "").rows.map(({ text }: { text: string }) => text), ["one", "two"]);
  assert.equal(await chat("session=web/t"), first);
  assert.equal(await chat("session=web/none"), undefined);
  assert.equal(await chat("session=__proto__/x"), undefined);
  f.writeTranscript("t", "a", Array.from({ length: 350 }, (_, i) => ({ type: "user", message: { content: `${i}` } })));
  const sizes = async (query: string) => {
    const { earlier, rows } = JSON.parse((await chat(query)) ?? "");
    return [earlier, rows.length, rows[0].text];
  };
  assert.deepEqual([await sizes("session=web/t"), await sizes("session=web/t&all")], [[50, 300, "50"], [0, 350, "0"]]);
});

test("a page that comes back to a chat gets its rows without a new read of the transcript", async () => {
  const show = async () => {
    const reader = (await get("/api/events?session=web/t")).body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (!text.includes("event: problem")) text += (await reader.read()).value ?? "";
    await reader.cancel();
    return JSON.parse(/event: chat\ndata: (.*)\n/.exec(text)?.[1] ?? "").rows.map(({ text }: { text: string }) => text);
  };
  const prompt = (content: string) => ({ type: "user", message: { content } });
  const file = f.writeTranscript("t", "a", [prompt("one"), prompt("x".repeat(100))]);
  assert.deepEqual((await show())[0], "one");
  // Claude Code never does this. It shows that the server does not look at the old part.
  writeFileSync(file, readFileSync(file, "utf8").replace("one", "two"));
  appendFileSync(file, `${JSON.stringify(prompt("new"))}\n`);
  assert.deepEqual(await show(), ["one", "x".repeat(100), "new"]);
  f.writeTranscript("t", "b", [prompt("after /clear")], -5);
  assert.deepEqual(await show(), ["after /clear"]);
});

test("the rows come before the status, also for a session without a transcript", async () => {
  // Without this, the page would take a prompt for lost although its row is on the way.
  const events = async () => {
    const reader = (await get("/api/events?session=web/t")).body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (!text.includes("event: problem")) text += (await reader.read()).value ?? "";
    await reader.cancel();
    return [...text.matchAll(/^event: (.*)\ndata: (.*)$/gm)].map(([, name, data]) => [name, name === "chat" ? JSON.parse(data ?? "").rows.length : undefined]);
  };
  assert.deepEqual(await events(), [["chat", 0], ["overview", undefined], ["problem", undefined]]);
  f.writeTranscript("t", "a", [{ type: "user", message: { content: "one" } }]);
  assert.deepEqual(await events(), [["chat", 1], ["overview", undefined], ["problem", undefined]]);
});

const handoffFile = () => join(f.home, "web/handoff.md");
const readHandoffView = async (): Promise<HandoffView> => (await get("/api/handoff?domain=web")).json();
const leadIs = (activity: Activity) => updateActivity(sessionFiles(f.home, "web", "lead").state, activity);
const leadPrompt = () => readFileSync(sessionFiles(f.home, "web", "lead").prompt, "utf8");

test("the page follows a handoff from the request to the file", async () => {
  assert.deepEqual(await readHandoffView(), {});
  const [status] = await act("lead", { action: "handoff", domain: "web" });
  assert.equal(status, 200);
  const { asked, ...rest } = await readHandoffView();
  assert.ok(Math.abs(Date.now() - Date.parse(asked ?? "")) < 5_000);
  assert.deepEqual(rest, {});
  assert.deepEqual((await untilOverview(() => true)).domains[0]?.handoff, { asked });

  // The message is gone when the lead begins to write, but the page still knows of the request.
  for (const message of readMessages(f.home, "web", "lead")) removeMessage(f.home, "web", "lead", message);
  assert.equal((await readHandoffView()).asked, asked);

  writeFileSync(handoffFile(), "Worker t is open.\n");
  const ready = await readHandoffView();
  assert.deepEqual([ready.text, ready.asked, Number.isNaN(Date.parse(ready.written ?? ""))], ["Worker t is open.\n", undefined, false]);
  assert.deepEqual((await untilOverview(({ domains }) => domains[0]?.handoff?.written !== undefined)).domains[0]?.handoff, { written: ready.written });
  assert.equal((await get("/api/handoff?domain=none")).status, 400);
});

test("the page starts a new lead with the text of the user", async () => {
  leadIs({ status: "done" });
  await act("lead", { action: "handoff", domain: "web" });
  writeFileSync(handoffFile(), "old text\n");
  const { written } = await readHandoffView();
  const [status, result] = await act("lead", { action: "new", domain: "web", text: "my text\r\nline 2\n", written });
  assert.deepEqual([status, (result as { output: string[] }).output[0]], [200, "started web/lead (new conversation)"]);
  assert.match(leadPrompt(), /\n> my text\n> line 2\n/);
  assert.deepEqual([existsSync(handoffFile()), readFileSync(join(f.home, "web/state/handoff.old.md"), "utf8")], [false, "my text\nline 2\n"]);
  assert.deepEqual(await readHandoffView(), {}, "the request is answered");
});

test("the page does not overwrite a handoff that changed in the meantime", async () => {
  leadIs({ status: "done" });
  writeFileSync(handoffFile(), "first");
  utimesSync(handoffFile(), 1_800_000_000, 1_800_000_000);
  const { written } = await readHandoffView();
  writeFileSync(handoffFile(), "second");
  const [status, result] = await act("lead", { action: "new", domain: "web", text: "mine", written });
  assert.equal(status, 400);
  assert.match((result as { error: string }).error, /the handoff has changed since you opened it, so orc did not overwrite it/);
  assert.equal(readFileSync(handoffFile(), "utf8"), "second");
  assert.ok(!existsSync(sessionFiles(f.home, "web", "lead").prompt), "the old lead still runs");
});

test("the page needs the text and the version for a new lead, or the choice to start without them", async () => {
  leadIs({ status: "done" });
  assert.match(JSON.stringify(await act("lead", { action: "new", domain: "web" })), /there is no handoff in/);
  writeFileSync(handoffFile(), "text");
  const { written } = await readHandoffView();
  assert.deepEqual(await act("lead", { action: "new", domain: "web", text: "x" }), [400, { error: '"written" is missing' }]);
  assert.deepEqual(await act("lead", { action: "new", domain: "web", text: "", written }), [400, { error: '"text" is missing' }]);
  assert.deepEqual(await act("lead", { action: "new", domain: "web", text: " \n", written }), [400, { error: "the handoff is empty" }]);
  assert.equal(readFileSync(handoffFile(), "utf8"), "text");
  assert.equal((await act("lead", { action: "new", domain: "web", handoff: "none" }))[0], 200);
  assert.ok(!existsSync(sessionFiles(f.home, "web", "lead").prompt), "there is no old conversation either");
});

test("the page gets the refusal for a lead in a turn, and the handoff stays", async () => {
  writeFileSync(handoffFile(), "text");
  const { written } = await readHandoffView();
  leadIs({ status: "working" });
  for (const input of [{ text: "mine", written }, { handoff: "none" }]) {
    const [status, result] = await act("lead", { action: "new", domain: "web", ...input });
    assert.equal(status, 400);
    assert.match((result as { error: string }).error, /web\/lead is in the middle of a turn/);
  }
  assert.deepEqual([(await readHandoffView()).written, readFileSync(handoffFile(), "utf8")], [written, "text"]);
});

test("a start that fails saves the text of the user, and the next try works with the new version", async () => {
  leadIs({ status: "done" });
  writeFileSync(handoffFile(), "text");
  const { written } = await readHandoffView();
  f.intercept = (command) => (command === "new-session" ? { code: 1, stdout: "", stderr: "no space" } : undefined);
  assert.equal((await act("lead", { action: "new", domain: "web", text: "mine", written }))[0], 400);
  f.intercept = () => undefined;
  const present = await readHandoffView();
  assert.equal(present.text, "mine\n");
  assert.equal((await act("lead", { action: "new", domain: "web", text: "mine", written: present.written }))[0], 200);
  assert.match(leadPrompt(), /\n> mine\n/);
});

test("after a new lead, the page gets the empty chat and not the old one", async () => {
  leadIs({ status: "done" });
  f.writeTranscriptOf(join(f.home, "web"), "old", [{ type: "user", message: { content: "old prompt" } }], 60);
  const reader = (await get("/api/events?session=web/lead")).body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  const chats = () => [...text.matchAll(/event: chat\ndata: (.*)\n\n/g)].map(([, data]) => JSON.parse(data ?? ""));
  while (chats().length === 0) text += (await reader.read()).value ?? "";
  await act("lead", { action: "new", domain: "web", handoff: "none" });
  while (chats().length === 1) text += (await reader.read()).value ?? "";
  await reader.cancel();
  assert.deepEqual([chats()[0].rows.length, chats()[1]], [1, { reset: true, earlier: 0, rows: [], queued: [] }]);
});

test("the page gets the context window of the open session, but only of a lead that runs", async () => {
  const usage = { input_tokens: 2, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 998 };
  const records = [{ type: "assistant", timestamp: new Date().toISOString(), message: { model: "m", usage, content: [] } }];
  f.writeTranscriptOf(join(f.home, "web"), "a", records);
  f.writeTranscript("t", "b", records);
  updateActivity(sessionFiles(f.home, "web", "lead").state, { status: "done" }, { model: "m", size: 200_000 });
  const contexts = async (query: string) => {
    const reader = (await get(`/api/events?${query}`)).body!.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (!text.includes("event: problem")) text += (await reader.read()).value ?? "";
    await reader.cancel();
    return [...text.matchAll(/event: context\ndata: (.*)\n\n/g)].map(([, data]) => JSON.parse(data ?? ""));
  };
  assert.deepEqual(await contexts("open=web/lead"), [{ used: 41_000, size: 200_000 }]);
  assert.deepEqual(await contexts("open=web/lead&session=web/lead"), [{ used: 41_000, size: 200_000 }]);
  assert.deepEqual(await contexts("open=web/t"), [null]);
  assert.deepEqual(await contexts("open=__proto__/lead"), [null]);
  assert.deepEqual(await contexts(""), []);
  f.sessions["orc-web"] = [];
  assert.deepEqual(await contexts("open=web/lead"), [null]);
});

/** A computer without a name and an email for git cannot commit the config. */
function setGitIdentity(t: TestContext): void {
  const old = process.env.GIT_CONFIG_GLOBAL;
  writeFileSync(join(f.root, "gitconfig"), "[user]\n\tname = t\n\temail = t@example.com\n");
  process.env.GIT_CONFIG_GLOBAL = join(f.root, "gitconfig");
  t.after(() => {
    if (old === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = old;
  });
}

/** Adds the domain "orc-config" and starts its draft, with these changes. */
async function startDraft(t: TestContext, changes: Record<string, string> = {}): Promise<(file: string, text: string) => void> {
  setGitIdentity(t);
  writeFileSync(join(f.home, "domains/orc-config.yaml"), `name: orc-config\nrepos: {app: ${f.repo}}\nmax_workers: 1\n`);
  await runConfig(["draft"], { config: loadConfig(f.home), tmux: f.tmux, env: f.env, print: () => {}, warn: () => {} });
  const write = (file: string, text: string) => writeFileSync(join(f.home, "orc-config/draft", file), text);
  for (const [file, text] of Object.entries({ "message.txt": "A reason", ...changes })) write(file, text);
  return write;
}

const readDraftView = async (): Promise<ConfigDraftView | null> => (await get("/api/config")).json();

/** Reads the stream of a page until it has told all once, and returns the news about the config. */
async function configNews(query = "open=orc-config/lead"): Promise<ConfigNews[]> {
  const reader = (await get(`/api/events?${query}`)).body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  while (!text.includes("event: problem")) text += (await reader.read()).value ?? "";
  await reader.cancel();
  assert.match(text, /event: overview\n/);
  assert.match(text, /event: problem\ndata: ""/);
  return [...text.matchAll(/event: config\ndata: (.*)\n\n/g)].map(([, data]) => JSON.parse(data ?? ""));
}

test("the page approves only the version that it showed", async (t) => {
  const write = await startDraft(t, { "config.yaml": "max_workers_total: 9\n" });
  const live = () => readFileSync(join(f.home, "config.yaml"), "utf8");
  const first = await readDraftView();
  assert.deepEqual([first?.message, first?.files.map(({ path, text }) => [path, text])], ["A reason", [["config.yaml", "max_workers_total: 9\n"]]]);
  write("config.yaml", "max_workers_total: 8\n");
  assert.match(JSON.stringify(await act("config", { action: "approve", id: first?.id })), /400,.*the draft has changed since you looked at it/);
  assert.deepEqual(await act("config", { action: "approve" }), [400, { error: '"id" is missing' }]);
  for (const action of ["draft", "check", "diff", "--new"]) assert.match(JSON.stringify(await act("config", { action })), /400,.*only approve or reject/);
  assert.equal(live(), "max_workers_total: 4\n");

  const { id } = (await readDraftView())!;
  assert.equal((await act("config", { action: "approve", id }, { origin: url }))[0], 401);
  assert.equal((await act("config", { action: "approve", id }, { cookie, origin: "http://127.0.0.1:3000" }))[0], 403);
  assert.equal(live(), "max_workers_total: 4\n");
  const [status, result] = await act("config", { action: "approve", id });
  assert.deepEqual([status, (result as { output: string[] }).output[0], live()], [200, "approved: A reason", "max_workers_total: 8\n"]);
  assert.equal(await readDraftView(), null);
});

test("a rejection tells the page the way back, and a draft with a problem or a conflict is not approved", async (t) => {
  const write = await startDraft(t, { "config.yaml": "max_workers_total: 0\n" });
  const wrong = (await readDraftView())!;
  assert.match(wrong.problems.join(), /max_workers_total/);
  assert.equal((await act("config", { action: "approve", id: wrong.id }))[0], 400);
  write("config.yaml", "max_workers_total: 9\n");
  writeFileSync(join(f.home, "config.yaml"), "max_workers_total: 5\n");
  const old = (await readDraftView())!;
  assert.deepEqual(old.conflicts, ["config.yaml"]);
  assert.match(JSON.stringify(await act("config", { action: "approve", id: old.id })), /400,.*Nothing was overwritten/);
  const [status, result] = await act("config", { action: "reject" });
  assert.equal(status, 200);
  assert.match((result as { output: string[] }).output[1] ?? "", /undo {2}mv .*draft\.old .*draft /);
  assert.equal((await act("config", { action: "reject" }))[0], 400);
});

test("only the page of the lead that drafts the config hears of the draft, and of each change", async (t) => {
  const write = await startDraft(t);
  for (const query of ["", "open=web/lead", "open=web/t", "session=orc-config/lead"]) assert.deepEqual(await configNews(query), []);
  const version = async () => (await configNews())[0]?.draft;
  const seen = [await version()];
  assert.equal(await version(), seen[0]);
  const changes: (() => unknown)[] = [
    () => write("message.txt", "Another reason"),
    () => write("config.yaml", "max_workers_total: 9\n"),
    () => write("notes.txt", "not a part of the config"),
    () => writeFileSync(join(f.home, "config.yaml"), "max_workers_total: 5\n"),
    // A domain with a lead cannot be removed.
    () => f.run(runLead, "stop", "web"),
    // The overview goes on with a draft that orc cannot read, and the request for the draft says why.
    () => write(".base.json", "{"),
  ];
  for (const change of changes) {
    await change();
    const next = await version();
    assert.ok(next !== undefined && !seen.includes(next), String(change));
    seen.push(next);
  }
  const broken = await get("/api/config");
  assert.deepEqual([broken.status, /no usable copy/.test(await broken.text())], [400, true]);
  rmSync(join(f.home, "orc-config/draft"), { recursive: true });
  assert.equal(await version(), undefined);
});

test("the page knows what is still to do for the config, also after a change by hand", async (t) => {
  await startDraft(t);
  rmSync(join(f.home, "orc-config/draft"), { recursive: true });
  leadIs({ status: "done" });
  const news = async () => (await configNews())[0]!;
  // The lead of "web" runs with the config of the fixture, which is the same.
  assert.deepEqual(await news(), { restartLeads: [], startLeads: [] });
  writeFileSync(join(f.home, "domains/web.yaml"), `name: web\nrepos: {app: ${f.repo}}\nmax_workers: 3\n`);
  writeFileSync(join(f.home, "domains/data.yaml"), `name: data\nrepos: {app: ${f.repo}}\nmax_workers: 1\n`);
  writeFileSync(join(f.home, "config.yaml"), "max_workers_total: 4\nweb: {port: 4000}\n");
  const { restartWeb, ...leads } = await news();
  assert.deepEqual(leads, { restartLeads: ["web"], startLeads: ["data"] });
  assert.match(restartWeb ?? "", /orc-web/);

  leadIs({ status: "working" });
  assert.match(JSON.stringify(await act("lead", { action: "restart", domain: "web" })), /400,.*in the middle of a turn/);
  leadIs({ status: "done" });
  assert.equal((await act("lead", { action: "restart", domain: "web" }))[0], 200);
  assert.equal((await act("lead", { action: "start", domain: "data" }))[0], 200);
  // A lead that the user has stopped is not new.
  assert.equal((await act("lead", { action: "stop", domain: "data" }))[0], 200);
  web.stop();
  await start();
  assert.deepEqual(await news(), { restartLeads: [], startLeads: [] });
});

test("a refused action returns the message of orc", async () => {
  assert.deepEqual(await act("rm", { session: "web/none" }), [400, { error: 'no session "web/none" (run "orc ls")' }]);
  assert.deepEqual(await act("send", { session: "web/t" }), [400, { error: '"text" is missing' }]);
  assert.deepEqual(await act("send", { session: ["web/t"], text: "x" }), [400, { error: '"session" must be a text' }]);
  assert.deepEqual(await act("send", []), [400, { error: "the request must be a JSON object" }]);
  assert.equal((await act("attach", {}))[0], 404);
  assert.deepEqual(log, []);
});

/** A terminal that records what it gets. */
class FakeTerminal implements Terminal {
  readonly calls: string[] = [];
  private data: (data: string) => void = () => {};
  private exit: (event: { exitCode: number }) => void = () => {};
  onData = (listener: (data: string) => void) => {
    this.data = listener;
    this.data("screen ✓");
    return { dispose: () => {} };
  };
  onExit = (listener: (event: { exitCode: number }) => void) => {
    this.exit = listener;
    return { dispose: () => {} };
  };
  write = (data: string | Buffer) => {
    this.calls.push(`write ${data}`);
    if (data === "exit") this.exit({ exitCode: 0 });
  };
  resize = (cols: number, rows: number) => void this.calls.push(`resize ${cols}x${rows}`);
  pause = () => {};
  resume = () => {};
  kill = () => void this.calls.push("kill");
}

function openTerminal(query: string, headers: Record<string, string> = { cookie, origin: url }): WebSocket {
  return new WebSocket(`${url.replace("http", "ws")}/api/terminal?${query}`, { headers });
}

async function closed(socket: WebSocket): Promise<[number, string]> {
  const [code, reason] = await once(socket, "close");
  return [code, String(reason)];
}

test("the terminal is a tmux client, and the worker belongs to the user after the first key", async () => {
  const terminal = new FakeTerminal();
  const opened: unknown[] = [];
  f.tmux.openTerminal = async (...args) => {
    opened.push(args);
    return terminal;
  };
  const socket = openTerminal("session=web/t&cols=80&rows=24");
  const [data] = await once(socket, "message");
  assert.equal(String(data), "screen ✓");
  assert.deepEqual(opened, [["web", "t", 80, 24]]);
  assert.equal(readControl(f.home, "web", "t"), undefined);
  for (const message of ['{"input":"ls"}', '{"cols":50,"rows":40}', '{"cols":0,"rows":40}', '{"cols":"1","rows":1}', "null", "{", '{"input":"exit"}']) socket.send(message);
  assert.deepEqual(await closed(socket), [4000, "The session has ended, or tmux has disconnected this terminal."]);
  assert.deepEqual(terminal.calls.slice(0, 3), ["write ls", "resize 50x40", "write exit"]);
  assert.ok(readControl(f.home, "web", "t"));
});

test("the page gets the rows of tmux, and then only those that it does not have", async () => {
  let history = Array.from({ length: 30 }, (_, i) => `row ${i}`);
  f.tmux.captureRows = async (domain, name, limit) => {
    assert.deepEqual([domain, name], ["web", "lead"]);
    return { size: history.length, rows: [...history.slice(-limit), "screen"] };
  };
  const read = async (known: Partial<RowsView> = {}) => {
    const query = new URLSearchParams({ session: "web/lead", size: String(known.size ?? 0), mark: known.mark ?? "" });
    return (await (await get(`/api/rows?${query}`)).json()) as RowsView;
  };
  const first = await read();
  assert.deepEqual([first.from, first.rows, first.size], [0, [...history, "screen"], 30]);
  history.push("new");
  const second = await read(first);
  assert.deepEqual([second.from, second.rows, second.size], [30, ["new", "screen"], 31]);
  // tmux has removed an old row, or has another width.
  history = history.slice(1).concat("newer");
  assert.equal((await read(second)).from, 0);

  // The first row of a long history moves only after each 1,000 rows.
  history = Array.from({ length: 7_200 }, (_, i) => `row ${i}`);
  const long = await read();
  assert.deepEqual([long.size, long.rows[0], long.rows.length], [4_200, "row 3000", 4_201]);
  history.push("new");
  assert.deepEqual((await read(long)).rows, ["new", "screen"]);

  assert.equal((await get("/api/rows?session=web/lead", {})).status, 401);
  assert.equal((await get("/api/rows?session=web/none")).status, 400);
});

test("a stop of the server disconnects the terminals and leaves the sessions", async () => {
  const terminal = new FakeTerminal();
  f.tmux.openTerminal = async () => terminal;
  const socket = openTerminal("session=web/lead&cols=80&rows=24");
  await once(socket, "message");
  web.stop();
  assert.equal((await closed(socket))[0], 1006);
  assert.deepEqual([terminal.calls, f.sessions["orc-web"]], [["kill"], ["lead", "t"]]);
  await start();
});

test("the terminal needs a login, the origin of the page and a session that runs", async () => {
  f.tmux.openTerminal = async () => assert.fail("must not open");
  const query = "session=web/t&cols=80&rows=24";
  for (const headers of [{ origin: url }, { cookie }, { cookie, origin: "http://127.0.0.1:3000" }]) {
    const [error] = await once(openTerminal(query, headers as Record<string, string>), "error").catch((error) => [error]);
    assert.match(String(error), /Unexpected server response: 403/);
  }
  assert.equal(readControl(f.home, "web", "t"), undefined);
  assert.deepEqual(await closed(openTerminal("session=web/none&cols=80&rows=24")), [4000, 'no session "web/none" (run "orc ls")']);
  assert.deepEqual(await closed(openTerminal("session=web/lead&cols=0&rows=24")), [4000, "the size of the terminal is not valid"]);
});

test("no agent can start the web UI", async () => {
  f.callerDomain = "web";
  await assert.rejects(f.run(runWeb), /only the user can start the web UI/);
});

test("the page gets the boards of a domain, the one with the newest post first, and the posts of one", async () => {
  const before = (await untilOverview(() => true)).domains[0]!;
  assert.ok(!("boards" in before) && before.workers.every((worker) => !("board" in worker)), "nothing changes without a board");
  await f.run(runNew, "web", "a", "--board", "one");
  await f.run(runNew, "web", "b", "--board", "two");
  await f.run(runPost, "--board", "two", "<b>older</b>");
  await sleep(5);
  await f.run(runPost, "--board", "one", "newer");
  const { boards = [], workers } = (await untilOverview(() => true)).domains[0]!;
  assert.deepEqual(boards.map(({ name, posts, workers }) => [name, posts, workers]), [["one", 1, 1], ["two", 1, 1]]);
  assert.deepEqual(workers.map(({ name, board }) => [name, board]), [["a", "one"], ["b", "two"], ["t", undefined]]);
  const response = await get("/api/board?domain=web&board=two");
  const { posts } = (await response.json()) as { posts: { time: string; from: string; text: string }[] };
  assert.deepEqual(posts.map(({ time, ...post }) => post), [{ from: "user", text: "<b>older</b>" }]);
  await f.run(runPost, "--board", "two", "newest");
  const next = await untilOverview(({ domains }) => domains[0]!.boards?.[0]?.posts === 2);
  assert.equal(next.domains[0]!.boards?.[0]?.name, "two");
  rmSync(boardFile(f.home, "web", "two"));
  assert.deepEqual((await untilOverview(() => true)).domains[0]!.boards?.map(({ name, posts }) => [name, posts]), [["one", 1], ["two", 0]]);
});

test("the posts of a board need a login, and the name of a board is no path", async () => {
  await f.run(runNew, "web", "a", "--board", "one");
  assert.equal((await get("/api/board?domain=web&board=one", {})).status, 401);
  for (const query of ["domain=web&board=nope", "domain=web&board=..%2Fstate%2Ft", "domain=..&board=one", "domain=web", "board=one"]) {
    assert.equal((await get(`/api/board?${query}`)).status, 400, query);
  }
});
