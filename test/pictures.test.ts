import assert from "node:assert/strict";
import { appendFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { ChatReader } from "../src/chat.ts";
import { check, tick } from "../src/daemon.ts";
import { sizeOf } from "../src/imagesize.ts";
import { runLead } from "../src/lead.ts";
import { runNew } from "../src/new.ts";
import { runRm } from "../src/sessions.ts";
import { filesDirectory, picturesDirectory, readState, sessionFiles } from "../src/state.ts";
import type { AnswerRow, Picture } from "../src/web/api.ts";
import { loginCookie } from "../src/web/auth.ts";
import { Login } from "../src/web/login.ts";
import { createWebServer } from "../src/web/server.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;
let shot: string;
let count = 0;

beforeEach(async () => {
  f = new Fixture();
  await f.startWorker();
  shot = join(f.root, "shot.png");
});

afterEach(() => f.dispose());

/** The start of a PNG, and a text that tells it from others. */
function png(width: number, height: number, text = ""): Buffer {
  const size = Buffer.alloc(8);
  size.writeUInt32BE(width);
  size.writeUInt32BE(height, 4);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1"), size, Buffer.from(text)]);
}

const answer = (text: string, more = {}) => ({
  type: "assistant",
  timestamp: new Date().toISOString(),
  message: { id: `m${++count}`, content: [{ type: "text", text }] },
  ...more,
});
const directory = (session = "t") => picturesDirectory(f.home, "web", session);
const copies = (session = "t") => (existsSync(directory(session)) ? readdirSync(directory(session)) : []);
/** Reads the transcript from the start, as for a page that opens. */
const read = () => (new ChatReader(100).read(f.env, readState(sessionFiles(f.home, "web", "t").state), filesDirectory(f.home, "web", "t"))?.rows ?? []) as AnswerRow[];
/** What the chat shows for one answer that comes now. */
function show(text: string): Record<string, Picture> | undefined {
  f.writeTranscript("t", "a", [answer(text)]);
  return read()[0]?.pictures;
}
const problem = (picture: Picture | undefined) => (picture && "problem" in picture ? picture.problem : undefined);
const contentOf = (picture: Picture | undefined) => {
  assert.ok(picture && "url" in picture, JSON.stringify(picture));
  return readFileSync(join(directory(), decodeURIComponent(picture.url.split("/").at(-1) ?? "")));
};

test("the chat shows a copy of a picture in an answer, with its size", () => {
  writeFileSync(shot, png(1440, 900));
  const picture = show(`done: x\n\n![The page](${shot})\n\nend`)?.[shot];
  const [file = ""] = copies();
  assert.match(file, /^[0-9a-f]{8}-shot\.png$/);
  assert.deepEqual(picture, { url: `/files/web/t/${file}`, width: 1440, height: 900 });
  assert.deepEqual(readFileSync(join(directory(), file)), png(1440, 900));
  assert.deepEqual([statSync(directory()).mode & 0o777, statSync(join(directory(), file)).mode & 0o777], [0o700, 0o600]);
});

test("an answer without a picture has none, and orc copies nothing", () => {
  writeFileSync(shot, png(10, 10));
  for (const text of [`see ${shot}`, `see \`![x](${shot})\``, `\`\`\`\n![x](${shot})\n\`\`\``, `[x](${shot})`, "![x](shot.png)", "wow![1]"]) {
    assert.equal(show(text), undefined, text);
  }
  assert.ok(!existsSync(join(f.home, ".pictures")));
});

test("an address on the web is never a picture", () => {
  for (const address of ["https://example.com/a.png", "http://127.0.0.1/a.png", "file://example.com/a.png", "data:image/png;base64,AA", "javascript:alert(1)"]) {
    assert.equal(show(`![x](${address})`), undefined, address);
  }
  assert.equal(problem(show("![x](//example.com/a.png)")?.["//example.com/a.png"]), "the file does not exist");
});

test("a path can have spaces and other letters, and can be a file address", () => {
  const path = join(f.root, "图 (1) $a.png");
  writeFileSync(path, png(3, 4));
  const address = pathToFileURL(path).href;
  const pictures = show(`![x](<${path}>) and ![y](${address})`);
  assert.deepEqual(Object.keys(pictures ?? {}), [path, address]);
  for (const picture of Object.values(pictures ?? {})) assert.deepEqual(contentOf(picture), png(3, 4));
  assert.match(copies()[0] ?? "", /^[0-9a-f]{8}-图-1-a\.png$/u);
});

test("says why there is no picture, and copies nothing", () => {
  const inRoot = (name: string, content?: Uint8Array | string) => {
    const path = join(f.root, name);
    if (content !== undefined) writeFileSync(path, content);
    return path;
  };
  const large = inRoot("large.png", png(10, 10));
  truncateSync(large, 10 * 1024 * 1024 + 1);
  writeFileSync(shot, png(10, 10));
  symlinkSync(shot, inRoot("link.png"));
  mkdirSync(inRoot("directory.png"));
  const problems: [string, string][] = [
    [inRoot("gone.png"), "the file does not exist"],
    [join(shot, "a.png"), "the file does not exist"],
    [inRoot("svg.png", "<svg/>"), "not a PNG, JPEG, GIF or WebP image"],
    [inRoot("pdf.png", "%PDF-1.7\n\0"), "not a PNG, JPEG, GIF or WebP image"],
    [inRoot("empty.png", ""), "not a PNG, JPEG, GIF or WebP image"],
    [inRoot("short.png", png(10, 10).subarray(0, 18)), "the image is damaged"],
    [inRoot("zero.png", png(0, 10)), "the image is damaged"],
    [large, "larger than 10 MB"],
    [inRoot("link.png"), "this is a link"],
    [inRoot("directory.png"), "this is not a file"],
    ["/dev/zero", "this is not a file"],
  ];
  const pictures = show(problems.map(([path]) => `![x](${path})`).slice(0, 10).join("\n"));
  for (const [path, expected] of problems.slice(0, 10)) assert.equal(problem(pictures?.[path]), expected, path);
  for (const [path, expected] of problems.slice(10)) assert.equal(problem(show(`![x](${path})`)?.[path]), expected, path);
  assert.deepEqual(copies(), []);
});

test("an answer shows at most 10 pictures", () => {
  const paths = Array.from({ length: 12 }, (_, i) => join(f.root, `${i}.png`));
  for (const path of paths) writeFileSync(path, png(10, 10));
  const pictures = Object.values(show(paths.map((path) => `![x](${path})`).join(" ")) ?? {});
  assert.deepEqual(pictures.map(problem), [...Array(10).fill(undefined), ...Array(2).fill("an answer shows at most 10 pictures")]);
  assert.equal(copies().length, 10);
});

test("the content decides about the type", () => {
  writeFileSync(shot, Buffer.from("\xff\xd8\xff\xe0\0\x04ab\xff\xff\xc4\0\x02\xff\xc2\0\x11\x08\x01\x02\x03\x04", "latin1"));
  const picture = show(`![x](${shot})`)?.[shot];
  assert.deepEqual(picture && "url" in picture && [picture.width, picture.height], [0x304, 0x102]);
});

test("reads the size of each type, and of no damaged file", () => {
  const webp = (kind: string, ...bytes: number[]) => Buffer.concat([Buffer.from(`RIFF\0\0\0\0WEBP${kind}\0\0\0\0`, "latin1"), Buffer.from(bytes)]);
  const size = (type: string, content: Buffer) => Object.values(sizeOf(`image/${type}`, content) ?? {});
  assert.deepEqual(size("gif", Buffer.from("GIF89a\x05\x01\x06\0", "latin1")), [261, 6]);
  assert.deepEqual(size("webp", webp("VP8 ", 0, 0, 0, 0x9d, 1, 0x2a, 0x40, 0x41, 0x32, 0)), [320, 50]);
  // 100 x 50: each number is one less, with 14 bits.
  assert.deepEqual(size("webp", webp("VP8L", 0x2f, 0x63, 0x40, 0x0c, 0)), [100, 50]);
  assert.deepEqual(size("webp", webp("VP8X", 0, 0, 0, 0, 0x8f, 1, 0, 0x57, 2, 0)), [400, 600]);
  assert.deepEqual(size("webp", webp("ALPH")), []);
  for (const type of ["png", "gif", "jpeg", "webp"]) assert.deepEqual(size(type, Buffer.from("\xff\xd8\xff\xe0", "latin1")), [], type);
});

test("an old answer keeps its picture if the agent writes the file again", async () => {
  writeFileSync(shot, png(1, 1, "old"));
  const old = answer(`![x](${shot})`);
  f.writeTranscript("t", "a", [old]);
  read();
  await sleep(20);
  writeFileSync(shot, png(2, 2, "new"));
  f.writeTranscript("t", "a", [old, answer(`![x](${shot})`)]);
  for (let i = 0; i < 2; i++) assert.deepEqual(read().map(({ pictures }) => contentOf(pictures?.[shot])), [png(1, 1, "old"), png(2, 2, "new")]);
  assert.equal(copies().length, 2, "a transcript that orc reads again gives no new copy");
});

test("orc never takes a file that has changed since the answer", async () => {
  writeFileSync(shot, png(1, 1));
  const old = answer(`![x](${shot})`);
  await sleep(20);
  // The time of the content is before the answer.
  const other = join(f.root, "other.png");
  writeFileSync(other, png(2, 2));
  utimesSync(other, 1, 1);
  renameSync(other, shot);
  f.writeTranscript("t", "a", [old]);
  assert.equal(problem(read()[0]?.pictures?.[shot]), "the file has changed since this answer");
  assert.deepEqual(copies(), []);
});

test("the daemon copies the pictures of each answer without a page", async () => {
  const run = () => f.run((_, context) => tick(context));
  const path = f.writeTranscript("t", "a", [answer("no picture")]);
  await run();
  assert.deepEqual(copies(), []);
  writeFileSync(shot, png(1, 1, "old"));
  // An answer in the middle of a turn. Claude Code still writes the second line.
  const [first, second] = [answer(`![x](${shot})`), answer(`![y](${shot})`)].map((record) => JSON.stringify(record));
  appendFileSync(path, `${first}\n${second?.slice(0, 50)}`);
  await run();
  assert.equal(copies().length, 1);
  appendFileSync(path, `${second?.slice(50)}\n`);
  await run();
  await run();
  assert.equal(copies().length, 2);
  rmSync(shot);
  assert.deepEqual(read().slice(1).map(({ pictures }) => contentOf(pictures?.[shot])), [png(1, 1, "old"), png(1, 1, "old")]);
  // The prompts, the tools and the subagents can have the same text.
  writeFileSync(shot, png(1, 1));
  const text = `![x](${shot})`;
  appendFileSync(path, [answer(text, { isSidechain: true }), { type: "user", message: { content: text } }].map((record) => `${JSON.stringify(record)}\n`).join(""));
  await run();
  assert.equal(copies().length, 2);
});

test("a problem with a copy stops neither the chat nor the daemon", async () => {
  writeFileSync(shot, png(1, 1));
  writeFileSync(join(f.home, ".pictures"), "not a directory");
  f.writeTranscript("t", "a", [answer(`![x](${shot})`), answer("next")]);
  await f.run((_, context) => tick(context));
  assert.deepEqual(read().map(({ text, pictures }) => [text, problem(pictures?.[shot])]), [
    [`![x](${shot})`, "orc cannot copy the file: ENOTDIR"],
    ["next", undefined],
  ]);
});

test("the page gets a picture only from its session and with the login, and an agent cannot read the copy", async () => {
  mkdirSync(join(f.home, "domains"));
  writeFileSync(join(f.home, "config.yaml"), "max_workers_total: 4\n");
  writeFileSync(join(f.home, "domains/web.yaml"), `name: web\nrepos: {app: ${f.repo}}\nmax_workers: 2\n`);
  writeFileSync(join(f.home, "web-token"), "a-long-test-token\n", { mode: 0o600 });
  await f.run(runNew, "web", "other");
  writeFileSync(shot, png(7, 7));
  const picture = show(`![x](${shot})`)?.[shot];
  const address = picture && "url" in picture ? picture.url : "";
  linkSync(shot, join(directory(), "not-from-orc.png"));
  symlinkSync(shot, join(directory(), "00000000-link.png"));
  const web = createWebServer({ home: f.home, web: f.config.web, login: new Login(f.config.web, f.home), tmux: f.tmux, env: f.env, account: f.account, log: (line) => assert.fail(line) });
  try {
    await once(web.server.listen(0, "127.0.0.1"), "listening");
    const cookie = loginCookie("a-long-test-token").split(";")[0] ?? "";
    const get = (path: string, headers: Record<string, string> = { cookie }) =>
      fetch(`http://127.0.0.1:${(web.server.address() as AddressInfo).port}${path}`, { headers, redirect: "manual" });
    const response = await get(address);
    assert.deepEqual([response.status, response.headers.get("content-type"), Buffer.from(await response.arrayBuffer())], [200, "image/png", png(7, 7)]);
    assert.equal((await get(address, {})).status, 303);
    const others = [address.replace("/t/", "/other/"), address.replace("/t/", "/lead/"), "/files/web/t/not-from-orc.png", "/files/web/t/00000000-link.png", `/files/web/t/${encodeURIComponent(shot)}`];
    for (const path of others) assert.equal((await get(path)).status, 404, path);
  } finally {
    web.stop();
  }
  const { allow } = JSON.parse(readFileSync(sessionFiles(f.home, "web", "t").settings, "utf8")).permissions as { allow: string[] };
  assert.deepEqual(allow.filter((rule) => rule.includes(".pictures")), []);
});

test("the pictures of a worker go away with it, and those of a lead after 30 days", async () => {
  await f.run(runLead, "start", "web");
  writeFileSync(shot, png(1, 1));
  f.writeTranscript("t", "a", [answer(`![x](${shot})`)]);
  f.writeTranscriptOf(join(f.home, "web"), "b", [answer(`![x](${shot})`), answer(`![x](${shot})`)]);
  await f.run((_, context) => tick(context));
  assert.deepEqual([copies().length, copies("lead").length], [1, 2]);
  const old = new Date(Date.now() - 31 * 24 * 3600 * 1000);
  utimesSync(join(directory("lead"), copies("lead")[0] ?? ""), old, old);
  assert.equal(await f.run((_, context) => check(context)), "removed 1 old file(s) of web/lead");
  await f.run(runRm, "web/t");
  assert.deepEqual([existsSync(directory()), copies("lead").length], [false, 1]);
});
