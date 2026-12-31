import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { type RawData, type WebSocket, WebSocketServer } from "ws";
import type { Context } from "../commands.ts";
import { isTyped, readControl } from "../control.ts";
import { OrcError } from "../errors.ts";
import { findSession, requireRunning, takeOver } from "../sessions.ts";
import type { Terminal } from "../tmux.ts";
import { Answers } from "./answers.ts";
import type { TerminalInput } from "./api.ts";

/** A phone that leaves the network closes nothing. Then tmux would keep its small window size. */
const PING_INTERVAL_MS = 20_000;
/** Above this, the program in the session waits for the browser. */
const MAX_WAITING_BYTES = 1024 * 1024;
const MAX_CELLS = 1_000;
/** The WebSocket protocol allows 123 bytes. */
const MAX_REASON_BYTES = 123;
/** Tells the page not to connect again. */
const ENDED = 4000;

interface Client {
  terminal: Terminal;
  /** The older lines, for the scrollback of the browser. */
  readHistory(): Promise<string>;
  /** True if a key takes the worker over from its lead, or keeps it with the user. */
  counts(input: string): Promise<boolean>;
  takeOver(): void;
}

/** Connects a browser to a tmux session. The browser is one more tmux client, next to those over SSH. */
export class Terminals {
  private readonly server = new WebSocketServer({ noServer: true, maxPayload: MAX_WAITING_BYTES });
  private readonly makeContext: () => Omit<Context, "print" | "warn">;
  private readonly log: (line: string) => void;

  constructor(makeContext: () => Omit<Context, "print" | "warn">, log: (line: string) => void) {
    this.makeContext = makeContext;
    this.log = log;
  }

  open(request: IncomingMessage, connection: Duplex, head: Buffer, params: URLSearchParams): void {
    this.server.handleUpgrade(request, connection, head, (socket) => {
      socket.on("error", () => socket.terminate());
      const fail = (error: Error) => {
        if (!(error instanceof OrcError)) this.log(`error: terminal: ${error.stack}`);
        socket.close(ENDED, cutBytes(error.message));
      };
      const client = this.start(params);
      const isOpen = () => socket.readyState === socket.OPEN;
      // The first messages can come before the terminal is ready. A key can wait for the screen, and the next one waits behind it.
      let last: Promise<void> = client.then((client) => connect(socket, client)).catch(fail);
      socket.on("message", (data) => {
        last = last.then(async () => isOpen() && handleInput(await client, data, isOpen)).then(() => {}, fail);
      });
    });
  }

  closeAll(): void {
    for (const socket of this.server.clients) socket.terminate();
  }

  private async start(params: URLSearchParams): Promise<Client> {
    const context = this.makeContext();
    const session = await findSession({ ...context, print: () => {}, warn: () => {} }, [params.get("session") ?? ""]);
    requireRunning(session);
    const [cols, rows] = [Number(params.get("cols")), Number(params.get("rows"))];
    if (!isSize(cols) || !isSize(rows)) throw new OrcError("the size of the terminal is not valid");
    const { domain, name } = session;
    const readHistory = async () => {
      try {
        return toScrollback(await context.tmux.captureHistory(domain, name), rows);
      } catch (error) {
        this.log(`error: history of ${domain}/${name}: ${(error as Error).message}`);
        return "";
      }
    };
    const terminal = await context.tmux.openTerminal(domain, name, cols, rows);
    const answers = new Answers(() => context.tmux.captureScreen(domain, name));
    return {
      terminal,
      readHistory,
      // With the control, each key counts. So orc looks at the screen only for the first key, and in a dialog.
      counts: async (input) =>
        session.state?.role === "worker" &&
        isTyped(input) &&
        (readControl(context.config.home, domain, name) !== undefined || !(await answers.has(input))),
      takeOver: () => void takeOver(context, session),
    };
  }
}

/** Puts the history above the screen. The empty lines move all of it off the screen, which tmux then draws. */
function toScrollback(history: string, rows: number): string {
  return history && `${history.replaceAll("\n", "\r\n")}\x1b[0m${"\r\n".repeat(rows - 1)}`;
}

function connect(socket: WebSocket, { terminal, readHistory }: Client): void {
  if (socket.readyState !== socket.OPEN) return terminal.kill();
  let isAlive = true;
  const timer = setInterval(() => {
    if (!isAlive) return socket.terminate();
    isAlive = false;
    socket.ping();
  }, PING_INTERVAL_MS);
  socket.on("pong", () => (isAlive = true));
  // tmux detaches the client. The session runs on.
  socket.on("close", () => {
    clearInterval(timer);
    terminal.kill();
  });
  const send = (data: string) => {
    if (socket.bufferedAmount > MAX_WAITING_BYTES) terminal.pause();
    socket.send(data, () => {
      if (socket.bufferedAmount <= MAX_WAITING_BYTES) terminal.resume();
    });
  };
  let isFirst = true;
  terminal.onData((data) => {
    if (!isFirst) return send(data);
    isFirst = false;
    // tmux sends only the screen to a new client. The size of the client moves lines between the screen and the
    // history, so the history is correct only after the first output.
    terminal.pause();
    void readHistory().then((history) => {
      send(history + data);
      terminal.resume();
    });
  });
  terminal.onExit(() => socket.close(ENDED, "The session has ended, or tmux has disconnected this terminal."));
}

async function handleInput({ terminal, counts, takeOver }: Client, data: RawData, isOpen: () => boolean): Promise<void> {
  let message: Partial<TerminalInput>;
  try {
    message = JSON.parse(String(data)) ?? {};
  } catch {
    return;
  }
  const { input, cols, rows } = message;
  if (typeof input === "string" && (await counts(input))) {
    // After the end of the session, a late key must not create a control file for a worker that is removed.
    if (!isOpen()) return;
    // Before the key, so that the daemon does not deliver a message into the text of the user.
    takeOver();
  }
  try {
    if (typeof input === "string") terminal.write(input);
    if (isSize(cols) && isSize(rows)) terminal.resize(cols, rows);
  } catch {
    // The terminal has ended, and the close message is on its way.
  }
}

function isSize(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) > 0 && Number(value) <= MAX_CELLS;
}

function cutBytes(text: string): string {
  return new TextDecoder().decode(new TextEncoder().encode(text).subarray(0, MAX_REASON_BYTES)).replace(/\ufffd$/, "");
}
