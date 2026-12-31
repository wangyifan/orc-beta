import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { boardFile, boardsDirectory, formatTime, heldPosts, MAX_POST, MAX_POSTS, oneLine, type Post, readPosts, USER, withBoard, workersOn } from "./board.ts";
import type { Context } from "./commands.ts";
import { type Config, findDomain, NAME } from "./config.ts";
import { readControl } from "./control.ts";
import { hash } from "./dialog.ts";
import { OrcError, UsageError } from "./errors.ts";
import { withLock } from "./lock.ts";
import { formatTable } from "./sessions.ts";
import { LEAD, readState, readStates, sessionFiles } from "./state.ts";

interface Board {
  domain: string;
  name: string;
}

/** Who runs the command: the user, a lead, or a worker with its board. */
type Caller = { name: typeof USER | typeof LEAD } | { name: string; board: Board };

/** orc post [--board <board>] <text> */
export async function runPost(args: string[], context: Context): Promise<void> {
  const { address, text: input } = parsePostArgs(args);
  const { config, print } = context;
  const caller = findCaller(context);
  const board = chooseBoard(config, caller, address);
  if (!board) throw new UsageError("expected --board <board>");
  const text = oneLine(input);
  const length = [...text].length;
  if (length === 0) throw new OrcError("the text is empty");
  if (length > MAX_POST) throw new OrcError(`the post has ${length} characters, and at most ${MAX_POST} are allowed`);
  const left = await addPost(config.home, board, { from: caller.name, text }, "board" in caller ? MAX_POSTS : Infinity);
  print(`posted to ${board.name}${left === Infinity ? "" : ` (${left} of ${MAX_POSTS} posts left)`}`);
  if (caller.name !== LEAD) return;
  const held = workersOn(config.home, board.domain, board.name).filter((name) => readControl(config.home, board.domain, name));
  for (const name of held) print(`  held for ${board.domain}/${name}: the user works in this session, and it gets the post after the release`);
}

/** No parseArgs, because the text can start with "-". */
function parsePostArgs(args: string[]): { address?: string | undefined; text: string } {
  const problem = "expected one <text> in quotes, and --board <board> before it";
  const isOption = args[0] === "--board";
  const joined = args[0]?.startsWith("--board=") ? args[0].slice("--board=".length) : undefined;
  const [text, ...rest] = args.slice(isOption ? 2 : joined === undefined ? 0 : 1);
  if (text === undefined || rest.length > 0 || /^--?[a-z][a-z-]*$/.test(text)) throw new UsageError(problem);
  return { address: isOption ? args[1] : joined, text };
}

/** orc board [<board>] */
export async function runBoard(args: string[], context: Context): Promise<void> {
  const [address, ...rest] = args;
  if (rest.length > 0 || address?.startsWith("-")) throw new UsageError("expected at most one <board>");
  const { config, print } = context;
  const caller = findCaller(context);
  const board = chooseBoard(config, caller, address);
  if (!board) return listBoards(config, print);

  const workers = workersOn(config.home, board.domain, board.name);
  // Otherwise the worker would read here what waits until the user releases it.
  const held = "board" in caller ? heldPosts(config.home, board.domain, caller.name, board.name) : new Set<number>();
  const posts = readPosts(boardFile(config.home, board.domain, board.name)).posts.filter(({ start }) => !held.has(start));
  print(`${board.name}   ${workers.length > 0 ? workers.join(", ") : "no workers any more"}`);
  if (posts.length === 0) print("no posts");
  for (const line of formatTable(posts.map(({ time, from, text }) => [formatTime(time), from, text]))) print(line);
  if (held.size > 0) print(`${held.size} from the lead, held until the user releases this session`);
}

function listBoards(config: Config, print: (line: string) => void): void {
  const boards = Object.keys(config.domains).flatMap((domain) => readBoards(config.home, domain));
  if (boards.length === 0) return print("no boards");
  const rows = boards.map(({ domain, name, workers, posts }) => {
    const last = posts.at(-1);
    return [config.scope === undefined ? `${domain}/${name}` : name, String(posts.length), last ? formatTime(last.time) : "-", workers.join(", ") || "-"];
  });
  for (const line of formatTable([["BOARD", "POSTS", "LAST", "WORKERS"], ...rows])) print(line);
}

export interface BoardSummary extends Board {
  /** The workers that are on it now, also in the queue or done. */
  workers: string[];
  posts: Post[];
}

/** Returns the boards of a domain, the one with the newest post first. An empty one without workers is of a failed `orc new`. */
export function readBoards(home: string, domain: string): BoardSummary[] {
  const states = readStates(home, domain);
  const boards = boardNames(home, domain, states).map((name) => ({ domain, name, workers: withBoard(states, name), posts: readPosts(boardFile(home, domain, name)).posts }));
  const last = ({ posts }: BoardSummary) => posts.at(-1)?.time ?? "";
  return boards.filter(({ workers, posts }) => workers.length > 0 || posts.length > 0).sort((a, b) => last(b).localeCompare(last(a)));
}

/** Only the names of files that can be a board, so a name from here is safe in a path. */
export function boardNames(home: string, domain: string, states = readStates(home, domain)): string[] {
  const directory = boardsDirectory(home, domain);
  const files = existsSync(directory) ? readdirSync(directory) : [];
  const used = [...states.values()].flatMap((state) => (state.role === "worker" && state.board) || []);
  // Somebody can have removed the file of a board that is in use.
  const names = files.flatMap((file) => /^(.+)\.jsonl$/.exec(file)?.[1] ?? []).filter((name) => NAME.test(name));
  return [...new Set([...names, ...used])].sort();
}

function findCaller({ config, env }: Context): Caller {
  const { ORC_SESSION: session = "" } = env;
  if (config.scope === undefined) return { name: USER };
  if (session === LEAD) return { name: LEAD };
  const { state: file } = sessionFiles(config.home, config.scope, session);
  const state = existsSync(file) ? readState(file) : undefined;
  if (state?.role !== "worker" || state.board === undefined) throw new OrcError("this session has no board, so it cannot read or write one");
  return { name: session, board: { domain: config.scope, name: state.board } };
}

/** Returns undefined if the caller must name a board, and does not. */
function chooseBoard(config: Config, caller: Caller, address: string | undefined): Board | undefined {
  if ("board" in caller) {
    const { domain, name } = caller.board;
    if (address !== undefined && address !== name && address !== `${domain}/${name}`) throw new OrcError(`a worker can only use its own board, "${name}"`);
    return caller.board;
  }
  return address === undefined ? undefined : findBoard(config, address);
}

/** Finds a board by <domain>/<board>, or by <board> if only one domain has that name. */
export function findBoard(config: Config, address: string): Board {
  const slash = address.indexOf("/");
  const name = address.slice(slash + 1);
  const domains = slash < 0 ? Object.keys(config.domains) : [findDomain(config, address.slice(0, slash)).name];
  const [found, ...others] = domains.filter((domain) => boardNames(config.home, domain).includes(name));
  if (found === undefined) throw new OrcError(`no board "${address}" (run "orc board")`);
  if (others.length > 0) throw new OrcError(`"${name}" is ambiguous: ${[found, ...others].map((domain) => `${domain}/${name}`).join(", ")}`);
  return { domain: found, name };
}

/** Adds a post, and returns how many more the sender can write. */
function addPost(home: string, { domain, name }: Board, post: Omit<Post, "time">, limit: number): Promise<number> {
  const file = boardFile(home, domain, name);
  // Without the lock, two posts of one worker could both be the last one, and the times could be out of order.
  return withLock(home, `board-${hash(`${domain}/${name}`)}`, async () => {
    const used = limit === Infinity ? 0 : readPosts(file).posts.filter(({ from }) => from === post.from).length;
    if (used >= limit) throw new OrcError(`"${post.from}" has no posts left: a worker can write at most ${limit} on a board`);
    mkdirSync(dirname(file), { recursive: true });
    const line = `${JSON.stringify({ time: new Date().toISOString(), ...post })}\n`;
    // One write for the line, and a half line of a crash stays alone.
    appendFileSync(file, endsLine(file) ? line : `\n${line}`);
    return limit - used - 1;
  });
}

function endsLine(file: string): boolean {
  const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  if (size === 0) return true;
  const last = Buffer.alloc(1);
  const handle = openSync(file, "r");
  try {
    readSync(handle, last, 0, 1, size - 1);
  } finally {
    closeSync(handle);
  }
  return last.toString() === "\n";
}

/**
 * Checks the board of a new worker, and returns the workers that are on it already. A board without workers is of an old
 * problem: its posts would come to the new worker as news.
 */
export function checkBoard(home: string, domain: string, board: string, task: string): string[] {
  if (!NAME.test(board)) throw new OrcError(`board name "${board}" must match ${NAME.source}`);
  if (task === USER) throw new OrcError(`a worker with a board cannot have the name "${USER}", because the posts of the user have it`);
  const workers = workersOn(home, domain, board);
  const { posts } = readPosts(boardFile(home, domain, board));
  const last = posts.at(-1);
  if (workers.length === 0 && last) {
    const count = posts.length === 1 ? "1 post" : `${posts.length} posts`;
    throw new OrcError(`the board "${board}" is of an old problem: it has ${count}, the last one from ${formatTime(last.time)}, and its workers are gone. Choose another name for the board ("orc board ${board}" prints the old one)`);
  }
  if (posts.some(({ from }) => from === task)) {
    throw new OrcError(`the name "${task}" is taken. Choose another name (a removed worker with this name has posts on the board "${board}")`);
  }
  return workers;
}

/** Makes the file, so that the lead can post before the first worker does. */
export function createBoard(home: string, domain: string, board: string): void {
  mkdirSync(boardsDirectory(home, domain), { recursive: true });
  appendFileSync(boardFile(home, domain, board), "");
}
