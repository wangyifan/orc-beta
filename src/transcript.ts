import { appendFileSync, closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { replaceFile } from "./files.ts";
import { isRunning } from "./process.ts";
import { conversationFile, LEAD, presentFile, readState, type Role, sessionFiles, type SessionState, updateConversation, type WorkerState } from "./state.ts";
import { startsNextTurn } from "./waiting-prompts.ts";

const FIRST_TAIL = 64 * 1024;
/** The largest part that orc reads at a time on its way back from the end of a file. */
const MAX_PART = 1024 * 1024;
const MAX_HEAD = 1024 * 1024;
const MOVE_MS = 10_000;
/** The id of a conversation is a part of a path and of a command. */
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface Conversation {
  /** The final text of the last finished turns, oldest first. */
  answers: string[];
  /** True if there is a prompt or tool call after the last answer. */
  working: boolean;
}

/** The fields that orc reads from a line of a transcript. */
export interface TranscriptRecord {
  type?: string;
  /** ISO 8601 */
  timestamp?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  isCompactSummary?: boolean;
  isApiErrorMessage?: boolean;
  /** In a record of the type "system": what happened, for example "compact_boundary". */
  subtype?: string;
  /** The name from /rename. */
  customTitle?: string;
  /** The id of the conversation that goes on with this one, for example after a move to the background. */
  continuedInSessionId?: string;
  /** In a record of the type "queue-operation": what Claude Code will tell Claude, such as a prompt or the end of a background task. */
  operation?: string;
  content?: unknown;
  /** In a prompt: "typed", "queued" for one that waited for the end of a turn, and others. */
  promptSource?: string;
  message?: { id?: string; model?: string; usage?: Usage; stop_reason?: string | null; content?: string | Block[] };
  attachment?: { type?: string; prompt?: string | Block[] };
}

/** The tokens of an answer. The three fields for the input are separate parts of it. */
export interface Usage {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

/** A part of a message: a text, a tool call or a result. */
export interface Block {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string | Block[];
  is_error?: boolean;
}

/** Returns the path of the present transcript of a session. */
export function sessionTranscript(env: NodeJS.ProcessEnv, state: SessionState): string | undefined {
  return sessionTranscripts(env, state)[0];
}

/**
 * Like sessionTranscript, but never the file of an older conversation: undefined as long as the present one has no file, for
 * example for a moment after /clear.
 */
export function presentTranscript(env: NodeJS.ProcessEnv, state: SessionState): string | undefined {
  const path = sessionTranscript(env, state);
  const known = presentId(state);
  if (path === undefined || known === undefined) return path;
  const hasFile = statSync(join(dirname(path), `${known}.jsonl`), { throwIfNoEntry: false }) !== undefined;
  return hasFile || readEnd(path)?.next === known ? path : undefined;
}

/** Returns the paths of all transcripts of a session: the present one, then the others, newest first. */
export function sessionTranscripts(env: NodeJS.ProcessEnv, state: SessionState): string[] {
  return listTranscripts(env, state.directory, presentId(state), startOf(state));
}

/** Like sessionTranscripts, for a lead that can be without a state file. */
export function leadTranscripts(env: NodeJS.ProcessEnv, directory: string, since = conversationStart(directory)): string[] {
  return listTranscripts(env, directory, readLine(presentFile(directory)), since);
}

function presentId(state: SessionState): string | undefined {
  return state.role === "lead" ? presentConversation(state.directory) : state.conversation;
}

/** An older transcript in a worktree belongs to a removed task with the same name. */
function startOf(state: SessionState): number {
  return state.role === "lead" ? conversationStart(state.directory) : Date.parse(state.created);
}

/** Where a hook comes from. */
export interface HookOrigin {
  event: string;
  source?: string | undefined;
  /** The process of Claude Code. An older version does not tell it. */
  pid?: number | undefined;
}

/** A conversation that started with the settings of a session of orc. */
interface Start {
  id: string;
  pid?: number | undefined;
  /** False for a session that the user started from the list of agents in the terminal. It gets the same settings. */
  isOwn: boolean;
  /** ISO 8601. Absent if an older version of orc noted it. */
  time?: string | undefined;
}

/** What tells the conversations of a lead or a worker from those of others. */
export interface Identity {
  role: Role;
  label: string;
  directory: string;
  /** The id of the present conversation, as the hooks know it. */
  present: string | undefined;
  /** The file with the starts, see sessionFiles(). */
  starts: string;
}

/** A lead can be without a state file. */
export function leadIdentity(home: string, domain: string): Identity {
  const directory = join(home, domain);
  return { role: "lead", label: `${domain}/${LEAD}`, directory, present: presentConversation(directory), starts: sessionFiles(home, domain, LEAD).starts };
}

export function workerIdentity(home: string, name: string, { domain, directory, conversation }: WorkerState): Identity {
  return { role: "worker", label: `${domain}/${name}`, directory, present: conversation, starts: sessionFiles(home, domain, name).starts };
}

const LAUNCH = "launch";
const OTHER = "other";

/** Notes that orc starts a session in tmux. The next start of a conversation is this session. */
export function noteLaunch(file: string): void {
  appendFileSync(file, `${LAUNCH} ${new Date().toISOString()}\n`);
}

/** Returns all starts, oldest first. `launched` is the time if orc has started the session since the last one. */
function readStarts(file: string): { starts: Start[]; launched: string | undefined } {
  const lines = (readLine(file) ?? "").split("\n");
  const starts = lines.flatMap((line): Start[] => {
    const [id = "", process, role, time] = line.split(" ");
    return ID.test(id) ? [{ id, pid: Number(process) || undefined, isOwn: role !== OTHER, time }] : [];
  });
  const [word, time = ""] = lines.at(-1)?.split(" ") ?? [];
  return { starts, launched: word === LAUNCH ? time : undefined };
}

/** Returns the times when a conversation started or went on in a new process, as far as orc knows them. */
export function startTimes(file: string, id: string): string[] {
  return readStarts(file).starts.flatMap((start) => (start.id === id && start.time ? [start.time] : []));
}

/**
 * True if a conversation is the one of the session for sure. For an older one, a hook must have seen it with the settings of
 * the session in this process: the user can open it again without orc, and another program can get the number of an old process.
 */
export function isOwnConversation({ present, starts: file }: Identity, id: string, pid: number | undefined): boolean {
  const start = readStarts(file).starts.findLast((start) => start.id === id);
  if (id === present) return start?.isOwn ?? true;
  return start !== undefined && start.isOwn && pid !== undefined && start.pid === pid;
}

/** Returns the ids of the conversations that the hooks saw as this session, and of its present one. */
export function ownConversations({ present, starts: file }: Identity): Set<string> {
  const isOwn = new Map(readStarts(file).starts.map((start) => [start.id, start.isOwn]));
  if (present !== undefined && !isOwn.has(present)) isOwn.set(present, true);
  return new Set([...isOwn].flatMap(([id, own]) => (own ? [id] : [])));
}

/** True if the process of the present conversation still runs, in tmux or in the background. Another program can have its number now. */
export function mayStillRun({ present, starts: file }: Identity): boolean {
  const pid = readStarts(file).starts.findLast(({ id }) => id === present)?.pid;
  return pid !== undefined && isRunning(pid);
}

/** Returns false if the conversation is not the one of the session. */
function noteStart(file: string, role: Role, id: string, { event, source, pid }: HookOrigin): boolean {
  const { starts, launched } = readStarts(file);
  // After /clear, the id is new, but the process is the same.
  const known = starts.findLast((start) => pid !== undefined && start.pid === pid) ?? starts.findLast((start) => start.id === id);
  if (event !== "SessionStart" || source === "compact") return known?.isOwn ?? true;
  // orc starts a session in tmux, and it goes to the background as "fork". So any other "startup" is a new session.
  const isOwn = launched !== undefined || (source !== "startup" && (known?.isOwn ?? true));
  // The time before the start: a prompt can wait already while this hook runs.
  appendFileSync(file, `${id} ${pid ?? "-"} ${isOwn ? role : OTHER} ${launched || new Date().toISOString()}\n`);
  return isOwn;
}

/** Returns the id of the present conversation of a lead, as the hooks know it. */
export function presentConversation(directory: string): string | undefined {
  return readLine(presentFile(directory));
}

/**
 * Notes which conversation a session has, from the input of a hook. The id is new after
 * /clear, /resume, /branch and a move to the background, and Claude Code then runs SessionStart. Another event can
 * come late from the old conversation, so it counts only if its conversation is newer.
 */
export function noteConversation({ state: file, starts }: Pick<ReturnType<typeof sessionFiles>, "state" | "starts">, origin: HookOrigin, path: string | undefined): void {
  const id = basename(path ?? "", ".jsonl");
  if (path === undefined || !ID.test(id)) return;
  const state = readState(file);
  // The hook of a session in another directory does not belong here.
  if (basename(dirname(path)) !== projectName(state.directory)) return;
  if (!noteStart(starts, state.role, id, origin)) return;
  const known = presentId(state);
  if (id === known) return;
  if (origin.event !== "SessionStart") {
    // For example an old lead that still runs in the background.
    if (readStart(path) < startOf(state)) return;
    const before = known === undefined ? undefined : readEnd(join(dirname(path), `${known}.jsonl`))?.time;
    if (before !== undefined && (readEnd(path)?.time ?? 0) <= before) return;
  }
  if (state.role === "lead") replaceFile(presentFile(state.directory), `${id}\n`);
  else updateConversation(file, id);
}

/**
 * True if the conversation goes on in the background: Claude Code ends its process in the terminal then, with the same
 * hook as after /exit. It writes this record 0.2 s before the hook. An old record is from an earlier move.
 */
export function hasJustMoved(path: string): boolean {
  if (!statSync(path, { throwIfNoEntry: false })) return false;
  return readTail(path, FIRST_TAIL).some((line) => {
    const { type, timestamp = "" } = parseRecord(line) ?? {};
    return type === "continued-in" && Date.now() - Date.parse(timestamp) < MOVE_MS;
  });
}

/**
 * Counts the background tasks of a session that still run. The hooks know only those at the end of the last turn. If a
 * task ends by itself, a new turn begins. But if the user stops one, or if a move to the background stops it, no hook
 * runs. Claude Code only notes it in the transcript.
 */
export function runningTasks(env: NodeJS.ProcessEnv, state: SessionState): number {
  const { backgroundTaskIds: ids = [], result, changed } = state;
  if (ids.length === 0) return 0;
  const since = Date.parse(result?.time ?? changed);
  // After /clear and a move to the background, the note can be in the file before the present one.
  const paths = sessionTranscripts(env, state).filter((path) => (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= since);
  const ended = new Set(paths.flatMap((path) => endedTasks(path, since)));
  return ids.filter((id) => !ended.has(id)).length;
}

const TASK_END = /<task-id>([^<]+)<\/task-id>[^]*<status>/;

/** Returns the ids of the tasks that ended after this time. It can also return some that ended before. */
function endedTasks(path: string, since: number): string[] {
  const { size } = statSync(path);
  for (let length = FIRST_TAIL; ; length *= 8) {
    const lines = readTail(path, length);
    const isOlder = (line: string) => Date.parse(parseRecord(line)?.timestamp ?? "") < since;
    if (length < size && !lines.some(isOlder)) continue;
    return lines.flatMap((line) => {
      if (!line.includes("<task-id>")) return [];
      const { type, operation, content } = parseRecord(line) ?? {};
      // Without a status, it is an event of a monitor that goes on.
      const id = type === "queue-operation" && operation === "enqueue" && typeof content === "string" && TASK_END.exec(content)?.[1];
      return id ? [id] : [];
    });
  }
}

/** Reads the last `count` answers of a session. */
export function readSession(env: NodeJS.ProcessEnv, state: SessionState, count: number): Conversation {
  const newest = sessionTranscript(env, state);
  return newest === undefined ? { answers: [], working: false } : readConversation(newest, count);
}

/** True if there is a prompt or tool call after the last answer. */
export function isWorking(env: NodeJS.ProcessEnv, state: SessionState): boolean {
  const path = sessionTranscript(env, state);
  return path !== undefined && (lastMessage(path)?.working ?? false);
}

/** The end of a conversation at some moment. */
export interface Place {
  /** Absent if the conversation had no message. */
  path?: string;
  /** In bytes. */
  size: number;
  /** The id of the last message, if it is an answer. Its next block belongs to the same answer. */
  answerId?: string | undefined;
}

export function presentPlace(env: NodeJS.ProcessEnv, state: SessionState): Place {
  const path = sessionTranscript(env, state);
  if (path === undefined) return { size: 0 };
  const { size } = statSync(path);
  const last = lastMessage(path, size);
  return last ? { path, size, answerId: last.text === undefined ? undefined : last.id } : { size: 0 };
}

/** True if Claude works now, or if there is a new answer or another conversation since `before`. */
export function hasGoneOn(env: NodeJS.ProcessEnv, state: SessionState, before: Place): boolean {
  const path = sessionTranscript(env, state);
  if (before.path !== undefined && path !== before.path) return true;
  if (path === undefined) return false;
  let isLast = true;
  for (const { id, text, working, end } of messagesFromEnd(path)) {
    if (isLast && working) return true;
    isLast = false;
    if (end <= before.size) return false;
    if (text !== undefined && (id === undefined || id !== before.answerId)) return true;
  }
  return false;
}

/** True if there is something to continue. After a crash, that can be a prompt without an answer. */
export function hasConversation({ answers, working }: Conversation): boolean {
  return working || answers.length > 0;
}

/** Returns the id that `claude --resume` needs, or undefined if there is nothing to continue. */
export function conversationToResume(transcripts: string[]): string | undefined {
  if (!transcripts.some((path) => hasConversation(readConversation(path, 1)))) return undefined;
  // After /clear, the present conversation has only that command, and Claude Code can resume it. A file without any message does not count.
  const present = transcripts.find((path) => readEnd(path)?.time !== undefined);
  return present && basename(present, ".jsonl");
}

/** Returns the path of the last transcript of a lead with a conversation, also from before `orc lead new`. */
export function newestConversation(env: NodeJS.ProcessEnv, directory: string): string | undefined {
  return leadTranscripts(env, directory, 0).find((path) => hasConversation(readConversation(path, 1)));
}

/** Leaves all present conversations of a lead behind. Returns a function that brings them back. */
export function leaveConversations(directory: string): () => void {
  const [present, since] = [presentFile(directory), conversationFile(directory)];
  const before = [present, since].map((file) => ({ file, line: readLine(file) }));
  rmSync(present, { force: true });
  replaceFile(since, `${new Date().toISOString()}\n`);
  return () => {
    for (const { file, line } of before) {
      if (line === undefined) rmSync(file, { force: true });
      else replaceFile(file, `${line}\n`);
    }
  };
}

function conversationStart(directory: string): number {
  const line = readLine(conversationFile(directory));
  return line === undefined ? 0 : Date.parse(line);
}

function readLine(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Claude Code names the directory of the transcripts after the real path of its working directory. */
function projectName(workingDirectory: string): string {
  return realpathSync(workingDirectory).replace(/[^a-zA-Z0-9]/g, "-");
}

/**
 * Lists the transcripts of a directory: the one with the id `known`, then the others, newest first. The time is the one of
 * the last message. The time of the file can be later, because Claude Code also changes an old file.
 */
function listTranscripts(env: NodeJS.ProcessEnv, workingDirectory: string, known: string | undefined, since: number): string[] {
  let directory: string;
  let names: string[];
  try {
    directory = join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects", projectName(workingDirectory));
    names = readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const files = names.flatMap((name) => {
    const path = join(directory, name);
    const end = name.endsWith(".jsonl") ? readEnd(path) : undefined;
    return end ? [{ id: basename(name, ".jsonl"), path, ...end }] : [];
  });
  const byId = new Map(files.map((file) => [file.id, file]));
  // The next transcript exists only after the first turn there.
  const next = (id: string | undefined) => byId.get(byId.get(id ?? "")?.next ?? "");
  const others = files
    .filter((file) => (file.time ?? file.modified) >= since)
    // First those that did not go on in another file, then those with a message.
    .sort((a, b) => Number(!!next(a.id)) - Number(!!next(b.id)) || Number(!a.time) - Number(!b.time) || (b.time ?? b.modified) - (a.time ?? a.modified));

  let present = byId.get(known ?? "");
  for (const seen = new Set(); present && next(present.id) && !seen.has(present); present = next(present.id)) seen.add(present);
  // A move to the background makes a new id. Until the first turn there, only the file before it has the conversation.
  if (!present?.time) present = others.find((file) => file.next !== undefined && file.next === (present?.id ?? known)) ?? present;
  return [...new Set([...(present ? [present] : []), ...others])].map(({ path }) => path);
}

interface TranscriptEnd {
  /** The time of the last message. Absent if there is no message. */
  time?: number;
  /** The id of the conversation that goes on with this one, if no message came after that. */
  next?: string | undefined;
}

/** So that orc reads a file again only after a change. The page asks once a second. */
const ends = new Map<string, { size: number; modified: number; end: TranscriptEnd }>();

/** Returns undefined if there is no such file. */
function readEnd(path: string): (TranscriptEnd & { modified: number }) | undefined {
  const { size, mtimeMs: modified } = statSync(path, { throwIfNoEntry: false }) ?? {};
  if (size === undefined || modified === undefined) return undefined;
  let entry = ends.get(path);
  if (entry?.size !== size || entry.modified !== modified) ends.set(path, (entry = { size, modified, end: findEnd(path, size, modified) }));
  return { ...entry.end, modified };
}

function findEnd(path: string, size: number, modified: number): TranscriptEnd {
  // A picture or the result of a tool can be a line of more than 1 MB.
  for (let length = FIRST_TAIL; ; length *= 8) {
    for (const line of readTail(path, length).reverse()) {
      const { type, timestamp = "", continuedInSessionId: next } = parseRecord(line) ?? {};
      if (type !== "user" && type !== "assistant" && type !== "continued-in") continue;
      return { time: Date.parse(timestamp) || modified, next: type === "continued-in" ? next : undefined };
    }
    if (length >= size) return {};
  }
}

/** Returns the time of the first record that has one. A fork copies the records with their times. */
function readStart(path: string): number {
  if (!statSync(path, { throwIfNoEntry: false })) return Infinity;
  for (const line of readPart(path, 0, MAX_HEAD).split("\n")) {
    const time = Date.parse(parseRecord(line)?.timestamp ?? "");
    if (time) return time;
  }
  return Infinity;
}

/** Returns the lines at the end of a file. The first one can be a part of a line. Then it is no JSON. */
export function readTail(path: string, length: number): string[] {
  const { size } = statSync(path);
  const start = Math.max(0, size - length);
  return readPart(path, start, size - start).split("\n");
}

export function readPart(path: string, start: number, length: number): string {
  return readBytes(path, start, start + length).toString("utf8");
}

export function readBytes(path: string, start: number, end: number): Buffer {
  const buffer = Buffer.alloc(end - start);
  return buffer.subarray(0, readInto(buffer, path, start));
}

/** Returns the number of bytes. It is smaller than the buffer at the end of the file. */
export function readInto(buffer: Buffer, path: string, start: number): number {
  const file = openSync(path, "r");
  try {
    return readSync(file, buffer, 0, buffer.length, start);
  } finally {
    closeSync(file);
  }
}

/** Returns the records of the last turn. Older ones can stand before them. */
function readLastTurn(path: string): TranscriptRecord[] {
  const { size } = statSync(path);
  for (let length = FIRST_TAIL; ; length *= 8) {
    const records = readTail(path, length).flatMap((line) => parseRecord(line) ?? []);
    // Several prompts can wait for the end of one turn, and a command between them makes more than one turn of them.
    const hasStart = records.some(({ type, promptSource = "queued" }) => type === "user" && promptSource !== "queued");
    if (hasStart || length >= size) return records;
  }
}

/** True if a prompt that waited begins the next turn now, directly after the end of a turn. `byUser` is true if the user stopped it. */
export function hasNextTurn(path: string, starts: string, byUser: boolean): boolean {
  return statSync(path, { throwIfNoEntry: false }) !== undefined && startsNextTurn(readLastTurn(path), startTimes(starts, basename(path, ".jsonl")), byUser);
}

/** Reads from the end, and only as far as it must: a transcript can have 250 MB. */
function readConversation(path: string, count: number): Conversation {
  /** The newest one first. */
  const answers: string[] = [];
  let working: boolean | undefined;
  let answerId: string | undefined;
  for (const { id, text, working: isOpen } of messagesFromEnd(path)) {
    working ??= isOpen;
    // Claude Code writes one record per content block. They share the message id, and no other message stands between them.
    const isSame = id !== undefined && id === answerId;
    if (!isSame && answers.length === count) break;
    if (text !== undefined) answers.push(isSame ? `${text}\n${answers.pop()}` : text);
    answerId = text !== undefined || isSame ? id : undefined;
  }
  return { answers: answers.reverse(), working: working ?? false };
}

/** A prompt, a result of a tool, or a block of Claude. */
interface Message {
  id?: string | undefined;
  /** True if Claude goes on after it. */
  working: boolean;
  /** Only in the answer at the end of a turn. */
  text?: string;
}

function lastMessage(path: string, size?: number): Message | undefined {
  for (const message of messagesFromEnd(path, size)) return message;
  return undefined;
}

/** Yields the messages of a conversation, the last one first. `end` is the place in the file after its line. */
function* messagesFromEnd(path: string, size?: number): Generator<Message & { end: number }> {
  for (const { line, end } of linesFromEnd(path, size)) {
    const message = toMessage(parseRecord(line));
    if (message) yield { ...message, end };
  }
}

/** Returns undefined for a record that says nothing about the turn. */
function toMessage(record: TranscriptRecord | undefined): Message | undefined {
  if (!record?.message || record.isMeta || record.isSidechain) return undefined;
  const { id, stop_reason: stopReason, content = [] } = record.message;
  if (record.type === "user") {
    const prompt = typeof content === "string" ? content : (content[0]?.text ?? "");
    return isLocalCommand(prompt) ? undefined : { working: !prompt.startsWith("[Request interrupted") };
  }
  if (record.type !== "assistant") return undefined;
  const working = !stopReason || stopReason === "tool_use";
  if (working || typeof content === "string") return { id, working };
  const text = content.flatMap((block) => (block.type === "text" && block.text ? [block.text] : [])).join("\n");
  return text === "" ? { id, working } : { id, working, text };
}

/** Yields the lines of a file, the last one first. It reads the file in parts, and only as far as the caller goes. */
export function* linesFromEnd(path: string, size = statSync(path).size): Generator<{ line: string; end: number }> {
  /** The parts of a line whose start is not read yet. */
  let rest: Buffer[] = [];
  let end = size;
  for (let start = size, length = FIRST_TAIL; start > 0; length = Math.min(length * 4, MAX_PART)) {
    const before = Math.max(0, start - length);
    let part = readBytes(path, before, start);
    start = before;
    for (let i = part.lastIndexOf("\n"); i >= 0; i = part.lastIndexOf("\n")) {
      yield { line: Buffer.concat([part.subarray(i + 1), ...rest]).toString("utf8"), end };
      rest = [];
      end = start + i;
      part = part.subarray(0, i);
    }
    rest.unshift(part);
  }
  yield { line: Buffer.concat(rest).toString("utf8"), end };
}

// Commands that the TUI runs itself, such as /model or !ls. Claude does not answer them.
function isLocalCommand(prompt: string): boolean {
  return /^<(command-|local-command-|bash-)/.test(prompt);
}

export function parseRecord(line: string): TranscriptRecord | undefined {
  try {
    return JSON.parse(line);
  } catch {
    // An empty line, or the last line while claude still writes it.
    return undefined;
  }
}
