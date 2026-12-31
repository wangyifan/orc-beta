import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { ChatReader } from "../src/chat.ts";
import { check } from "../src/daemon.ts";
import { runGc } from "../src/gc.ts";
import { runLead } from "../src/lead.ts";
import { runNew } from "../src/new.ts";
import { runRm } from "../src/sessions.ts";
import { filesDirectory, readState, sessionFiles, writeState } from "../src/state.ts";
import type { PromptRow } from "../src/web/api.ts";
import { loginCookie } from "../src/web/auth.ts";
import { MAX_FILE_BYTES, refusalOf, typeOf } from "../src/web/filetype.ts";
import { createWebServer, type WebServer } from "../src/web/server.ts";
import { FakeTui } from "./fake-tui.ts";
import { Fixture } from "./fixture.ts";

const TOKEN = "a-long-test-token";
const PNG = Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1");
const JPEG = Buffer.from("\xff\xd8\xff\xe0\0\x10JFIF", "latin1");
const PDF = Buffer.from("%PDF-1.7\n\0");
const HEIC = Buffer.from("\0\0\0\x24ftypheic\0\0\0\0", "latin1");

let f: Fixture;
let web: WebServer;
let url: string;
let cookie: string;

beforeEach(async () => {
  f = new Fixture();
  // The server reads the config from the files for each request.
  mkdirSync(join(f.home, "domains"), { recursive: true });
  writeFileSync(join(f.home, "config.yaml"), "max_workers_total: 4\n");
  writeFileSync(join(f.home, "domains/web.yaml"), `name: web\nrepos: {app: ${f.repo}}\nmax_workers: 2\n`);
  writeFileSync(join(f.home, "web-token"), `${TOKEN}\n`, { mode: 0o600 });
  await f.run(runLead, "start", "web");
  await f.run(runNew, "web", "t");
  web = createWebServer({ home: f.home, web: f.config.web, tmux: f.tmux, env: f.env, account: f.account, log: (line) => assert.fail(line) });
  await once(web.server.listen(0, "127.0.0.1"), "listening");
  url = `http://127.0.0.1:${(web.server.address() as AddressInfo).port}`;
  cookie = loginCookie(TOKEN).split(";")[0] ?? "";
});

afterEach(() => {
  web.stop();
  f.dispose();
});

const directory = (session = "t") => filesDirectory(f.home, "web", session);
const stored = (session = "t") => (existsSync(directory(session)) ? readdirSync(directory(session)) : []);

async function upload(name: string, content: Uint8Array | string, session = "web/t", headers: Record<string, string> = { cookie, origin: url }) {
  const response = await fetch(`${url}/api/upload?${new URLSearchParams({ session, name })}`, { method: "POST", headers, body: Buffer.from(content) });
  const { file = "", error = "" } = (await response.json()) as { file?: string; error?: string };
  return { status: response.status, file, error };
}

async function send(input: unknown): Promise<[number, { error?: string }]> {
  const response = await fetch(`${url}/api/send`, { method: "POST", headers: { cookie, origin: url }, body: JSON.stringify(input) });
  return [response.status, (await response.json()) as { error?: string }];
}

const get = (path: string, headers: Record<string, string> = { cookie }) => fetch(url + path, { headers, redirect: "manual" });

test("an upload goes into the directory of the session, and nobody else can read it", async () => {
  const { status, file } = await upload("shot.png", PNG);
  assert.equal(status, 200);
  assert.match(file, /^[0-9a-f]{8}-shot\.png$/);
  assert.deepEqual(readFileSync(join(directory(), file)), PNG);
  assert.equal(directory(), join(f.home, "web/files/t"));
  assert.deepEqual([statSync(directory()).mode & 0o777, statSync(join(directory(), file)).mode & 0o777], [0o700, 0o600]);
  assert.equal(f.git(f.worktree("t"), "status", "--porcelain"), "", "a worker cannot commit the file");
});

test("an upload needs the login and the origin of the page", async () => {
  assert.equal((await upload("a.png", PNG, "web/t", { origin: url })).status, 401);
  for (const headers of [{ cookie }, { cookie, origin: "http://127.0.0.1:3000" }, { cookie, origin: "null" }]) {
    const { status, error } = await upload("a.png", PNG, "web/t", headers as Record<string, string>);
    assert.deepEqual([status, error], [403, "the request comes from another site"]);
  }
  assert.ok(!existsSync(join(f.home, "web/files")));
});

test("a file has at most 32 MB, and the other requests still have 1 MB", async () => {
  const large = Buffer.alloc(MAX_FILE_BYTES + 1, "a");
  assert.equal((await upload("fits.txt", large.subarray(1))).status, 200);
  assert.deepEqual(await upload("large.txt", large), { status: 400, file: "", error: "the request is too large (at most 32 MB)" });
  assert.equal(stored().length, 1);
  assert.deepEqual(await send({ session: "web/t", text: "a".repeat(1024 * 1024) }), [400, { error: "the request is too large (at most 1 MB)" }]);
});

test("a name never leads out of the directory, and keeps its ending", async () => {
  const names = {
    "../../../etc/passwd": "etc-passwd",
    "..\\..\\evil.md": "evil.md",
    "/etc/cron.d/x.md": "etc-cron.d-x.md",
    "..": "file",
    "": "file",
    ".env": "env",
    "a\nb\x1b[31m\0.txt": "a-b-31m-.txt",
    "- $(rm x) `y`.txt": "rm-x-y-.txt",
    "截图 2026.txt": "截图-2026.txt",
    "u\u0308ber.txt": "über.txt",
    [`${"长".repeat(300)}.csv`]: `${"长".repeat(40)}.csv`,
  };
  for (const [name, safe] of Object.entries(names)) {
    const { status, file } = await upload(name, "text");
    assert.deepEqual([status, file.slice(9)], [200, safe], name);
  }
  assert.equal(stored().length, Object.keys(names).length);
  assert.deepEqual(readdirSync(join(f.home, "web/files")), ["t"]);
});

test("a session name never leads out of the directory", async () => {
  for (const session of ["", "web/..", "web/../state", "web/none", "web/t/..", "../t", "none/t", "memory/t"]) {
    assert.equal((await upload("a.png", PNG, session)).status, 400, session);
  }
  // Somebody else started this tmux session, so orc has no name for it that is safe.
  f.sessions["orc-web"]?.push("manual");
  assert.match((await upload("a.png", PNG, "web/manual")).error, /web\/manual has no state file/);
  assert.ok(!existsSync(join(f.home, "web/files")));
});

test("two files with one name do not overwrite each other", async () => {
  const files = await Promise.all(["one", "two", "three"].map((content) => upload("image.txt", content)));
  assert.equal(new Set(files.map(({ file }) => file)).size, 3);
  assert.deepEqual(files.map(({ file }) => readFileSync(join(directory(), file), "utf8")), ["one", "two", "three"]);
});

test("refuses what Claude cannot read, and says why", async () => {
  const refusals: [string, Uint8Array, RegExp][] = [
    ["IMG_1.HEIC", HEIC, /^IMG_1\.HEIC is a HEIC image, which Claude cannot read\. Save it as JPEG or PNG first\.$/],
    ["IMG_1.jpg", HEIC, /is a HEIC image/],
    ["a.zip", Buffer.from("PK\x03\x04\0\0"), /^Claude cannot read a\.zip\. It reads images \(PNG, JPEG, GIF, WebP\), PDFs and text files\.$/],
    ["clip.mp4", Buffer.from("\0\0\0\x20ftypisom\0\0", "latin1"), /^Claude cannot read clip\.mp4/],
    ["empty.txt", Buffer.alloc(0), /^empty\.txt is empty$/],
    ["page.png", Buffer.from("<html>"), /^page\.png is damaged: its content does not fit its ending$/],
    ["page.pdf", Buffer.from("<html>"), /^page\.pdf is damaged/],
  ];
  for (const [name, content, message] of refusals) {
    const { status, error } = await upload(name, content);
    assert.equal(status, 400);
    assert.match(error, message);
  }
  assert.deepEqual(stored(), []);
});

test("the content decides about the type, and the ending follows it", async () => {
  const webp = Buffer.from("RIFF\x01\x02\x03\x04WEBPVP8 ", "latin1");
  assert.deepEqual([PNG, JPEG, PDF, webp, Buffer.from("GIF89a\0"), Buffer.from("größer"), HEIC].map(typeOf), [
    "image/png", "image/jpeg", "application/pdf", "image/webp", "image/gif", "text/plain", undefined,
  ]);
  const saved = async (name: string, content: Uint8Array) => (await upload(name, content)).file.slice(9);
  assert.equal(await saved("photo.JPEG", JPEG), "photo.JPEG");
  assert.equal(await saved("photo", JPEG), "photo.jpg");
  assert.equal(await saved("photo.jpg", PNG), "photo.jpg.png");
  assert.equal(await saved("notes", Buffer.from("x")), "notes");
  assert.equal(refusalOf("a.svg", Buffer.from("<svg/>")), undefined, "Claude reads it as a text");
});

test("the browser shows only images, and saves all other files", async () => {
  const headersOf = async (name: string, content: Uint8Array | string) => {
    const { file } = await upload(name, content);
    const response = await get(`/files/web/t/${encodeURIComponent(file)}`);
    assert.deepEqual([response.status, Buffer.from(await response.arrayBuffer())], [200, Buffer.from(content)]);
    const { headers } = response;
    assert.equal(headers.get("x-content-type-options"), "nosniff");
    assert.match(headers.get("content-security-policy") ?? "", /^default-src 'none';.* sandbox$/);
    assert.equal(headers.get("cross-origin-resource-policy"), "same-origin");
    return [headers.get("content-type"), headers.get("content-disposition")?.split(";")[0]];
  };
  assert.deepEqual(await headersOf("a.png", PNG), ["image/png", "inline"]);
  assert.deepEqual(await headersOf("图.jpg", JPEG), ["image/jpeg", "inline"]);
  const script = "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>";
  const { file } = await upload("会议 1.pdf", PDF);
  const disposition = (await get(`/files/web/t/${encodeURIComponent(file)}`)).headers.get("content-disposition");
  assert.equal(disposition, `attachment; filename*=UTF-8''${encodeURIComponent("会议-1.pdf")}`);
  for (const [name, content] of [["a.svg", script], ["a.html", script], ["a.xhtml", script], ["a.js", "alert(1)"], ["a.pdf", PDF]] as const) {
    assert.deepEqual(await headersOf(name, content), ["application/octet-stream", "attachment"], name);
  }
});

test("the page policy did not change", async () => {
  const policy = (await get("/")).headers.get("content-security-policy") ?? "";
  assert.match(policy, /img-src 'self'; /);
  assert.doesNotMatch(policy, /blob:|data:/);
});

test("a file needs the login, and only files of the sessions have an address", async () => {
  const { file } = await upload("a.txt", "x");
  for (const headers of [{}, { cookie: "orc_login=9999999999.x" }]) {
    const response = await get(`/files/web/t/${file}`, headers as Record<string, string>);
    assert.deepEqual([response.status, response.headers.get("location")], [303, "/login"]);
  }
  symlinkSync(join(f.home, "web-token"), join(directory(), "00000000-link.txt"));
  mkdirSync(join(directory(), "00000000-directory"));
  writeFileSync(join(directory(), "other.txt"), "not from orc");
  writeFileSync(join(f.home, "web/files/00000000-a.txt"), "x");
  const paths = [
    "web/t/00000000-link.txt", "web/t/00000000-directory", "web/t/other.txt", "web/t/00000000-none.txt", `web/t/${file}/x`, "web/t/", "web/t", "",
    `web/lead/${file}`, `none/t/${file}`, `__proto__/t/${file}`, "web/..%2f..%2fweb-token/x", "web/t/..%2f..%2f..%2fweb-token", "web/t/%2e%2e%2f%2e%2e%2fstate%2ft.json",
    "web/%2e%2e/00000000-a.txt", "web/t/%ff", "web/t/%00",
  ];
  for (const path of paths) assert.equal((await get(`/files/${path}`)).status, 404, path);
  assert.equal((await get(`/files/web/t/${file}`)).status, 200);
});

test("a prompt has the absolute paths below a heading, also without a text", async () => {
  f.tui = new FakeTui();
  f.writeTranscript("t", "a", [{ type: "user", message: { content: "q" } }]);
  f.writeTranscriptOf(join(f.home, "web"), "a", [{ type: "user", message: { content: "q" } }]);
  const [a, b] = [(await upload("a.png", PNG)).file, (await upload("b.pdf", PDF)).file];
  assert.equal((await send({ session: "web/t", text: "look\n", files: [a, b] }))[0], 200);
  assert.equal((await send({ session: "web/t", text: "", files: [a] }))[0], 200);
  const forLead = (await upload("c.png", PNG, "web/lead")).file;
  assert.equal((await send({ session: "web/lead", text: "", files: [forLead] }))[0], 200);
  assert.deepEqual(f.pasted, [
    `[from: user] look\n\nFiles for this prompt:\n- ${directory()}/${a}\n- ${directory()}/${b}`,
    `[from: user] Files for this prompt:\n- ${directory()}/${a}`,
    // Not only the path: Claude Code would take it for a picture that somebody dropped into the terminal.
    `Files for this prompt:\n- ${directory("lead")}/${forLead}`,
  ]);
});

test("a prompt with files has the same limits as each other prompt", async () => {
  f.tui = new FakeTui();
  const { file } = await upload("a.png", PNG);
  const refusal = async (input: object) => {
    const [status, { error }] = await send({ session: "web/t", ...input });
    assert.equal(status, 400);
    return error;
  };
  assert.match((await refusal({ text: "!rm -rf x", files: [file] })) ?? "", /shell mode in Claude Code/);
  assert.match((await refusal({ text: "a\x1b[201~b", files: [file] })) ?? "", /control characters/);
  assert.equal(await refusal({ text: "", files: [] }), '"text" is missing');
  assert.equal(await refusal({ text: "x", files: "a" }), '"files" must be a list of names');
  assert.equal(await refusal({ text: "x", files: [1] }), '"files" must be a list of names');
  for (const name of ["00000000-gone.png", "../../state/t.json", "/etc/passwd", `../lead/${file}`]) {
    assert.equal(await refusal({ text: "x", files: [name] }), `web/t has no file "${name}". Add it again.`);
  }
  assert.deepEqual(f.pasted, []);
});

test("the chat shows the files and not their paths, also after a reload", async () => {
  const [a, b] = [(await upload("图 1.png", PNG)).file, (await upload("b.pdf", PDF)).file];
  const list = `Files for this prompt:\n- ${directory()}/${a}\n- ${directory()}/${b}`;
  const paste = (text: string) => `\n\n<pasted_content id="1">\n${text}\n</pasted_content id="1">\n`;
  const prompts = [
    paste(`[from: user] look\n\n${list}`),
    `[from: user] ${list}`,
    // A list that orc did not write stays a text.
    `[from: user] Files for this prompt:\n- /etc/passwd`,
    `[from: user] Files for this prompt:\n- ${directory()}/../../state/t.json`,
    `[from: user] Files for this prompt: none`,
  ];
  f.writeTranscript("t", "a", prompts.map((content) => ({ type: "user", message: { content } })));
  const read = () => new ChatReader(100).read(f.env, readState(sessionFiles(f.home, "web", "t").state), directory())?.rows as PromptRow[];
  const files = [
    { name: "图-1.png", url: `/files/web/t/${encodeURIComponent(a)}`, isImage: true },
    { name: "b.pdf", url: `/files/web/t/${b}`, isImage: false },
  ];
  assert.deepEqual(read().map(({ text, files }) => ({ text, files })), [
    { text: "look", files },
    { text: "", files },
    ...prompts.slice(2).map((text) => ({ text: text.slice("[from: user] ".length), files: undefined })),
  ]);
  assert.deepEqual(read(), read());
  assert.equal((await get(files[0]!.url)).headers.get("content-type"), "image/png");
});

test("a session can read only its own files without a question", async () => {
  await f.run(runNew, "web", "other");
  const permissions = (session: string) => JSON.parse(readFileSync(sessionFiles(f.home, "web", session).settings, "utf8")).permissions;
  for (const session of ["t", "other", "lead"]) {
    const { allow, deny } = permissions(session) as { allow: string[]; deny: string[] };
    const rules = [...allow, ...deny].filter((rule) => rule.includes(`${f.home}/web`));
    assert.deepEqual(rules, [`Read(/${f.home}/web/files/${session}/**)`]);
    assert.ok(allow.includes(rules[0] ?? ""));
  }
});

test("`orc rm` and `orc gc` remove the files of a worker, and no other files", async () => {
  await f.run(runNew, "web", "old");
  for (const session of ["t", "old", "lead"]) assert.equal((await upload("a.png", PNG, `web/${session}`)).status, 200);
  await f.run(runRm, "web/t");
  assert.deepEqual(readdirSync(join(f.home, "web/files")).sort(), ["lead", "old"]);
  const { state } = sessionFiles(f.home, "web", "old");
  writeState(state, { ...readState(state), status: "done", changed: new Date(0).toISOString() });
  await f.run(runGc);
  assert.deepEqual(readdirSync(join(f.home, "web/files")), ["lead"]);
  await f.run(runLead, "stop", "web");
  assert.equal(stored("lead").length, 1, "the next start continues the conversation");
});

test("the daemon removes the files of a lead after 30 days, and says so", async () => {
  const [old, recent] = [(await upload("old.png", PNG, "web/lead")).file, (await upload("recent.png", PNG, "web/lead")).file];
  const ofWorker = (await upload("old.png", PNG)).file;
  writeFileSync(join(directory("lead"), "mine.txt"), "not from orc");
  const setAge = (path: string, days: number) => utimesSync(path, new Date(), new Date(Date.now() - days * 24 * 3600 * 1000));
  setAge(join(directory("lead"), old), 31);
  setAge(join(directory("lead"), "mine.txt"), 31);
  setAge(join(directory("lead"), recent), 29);
  setAge(join(directory(), ofWorker), 31);
  const run = () => f.run((_, context) => check(context));
  assert.equal(await run(), "removed 1 old file(s) of web/lead");
  assert.deepEqual([stored("lead").sort(), stored()], [["mine.txt", recent].sort(), [ofWorker]]);
  assert.equal(await run(), "");
});
