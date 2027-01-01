import type { FitAddon } from "@xterm/addon-fit";
import type { ILink, Terminal } from "@xterm/xterm";
import type { SessionView, TerminalInput } from "../web/api.ts";
import { isTyped, MAX_HISTORY_ROWS } from "../web/shared.ts";
import { button } from "./client.ts";
import { hasTerminal, shouldConnect } from "./connect.ts";
import { h } from "./dom.ts";
import { bytesOf, pageOf } from "./keys.ts";
import { findLinks, OTHER, type Row } from "./links.ts";
import { Past } from "./past.ts";
import type { Tab } from "./session.ts";
import { needsUser } from "./status.ts";

/** The server uses this code when a new connection makes no sense. */
const ENDED = 4000;
const RETRY_MS = 2_000;
const NARROW_PX = 700;
const NARROW_FONT_PX = 11;
/** A character of Hack is 0.602 em wide, so a cell is 8 px wide, as in Warp. */
const FONT_PX = 13.29;
/** The history loads so long after the first output, when the screen is complete. */
const PREPARE_MS = 100;
/** The terminal opens without its font after this time. */
const FONT_WAIT_MS = 1_000;
const FACES = ["", "bold", "italic", "italic bold"];

/** A URL is searched in so many rows above and below the pointer. */
const LINK_ROWS = 50;
/** A click that moves more than this is a drag. */
const DRAG_PX = 5;

/** The keys that a phone keyboard does not have. A narrow phone shows the first six, and the others after a swipe. */
const KEYS: [label: string, name: string, data: string][] = [
  ["Esc", "Escape", "\x1b"],
  ["↑", "Up", "\x1b[A"],
  ["↓", "Down", "\x1b[B"],
  ["←", "Left", "\x1b[D"],
  ["→", "Right", "\x1b[C"],
  ["Enter", "Enter", "\r"],
  ["Tab", "Tab", "\t"],
  ["⇧Tab", "Shift Tab", "\x1b[Z"],
  ["^C", "Control C", "\x03"],
];

/** The tmux session of an agent. It is one more tmux client, so other terminals show the same screen. */
export class TerminalTab implements Tab {
  readonly element: HTMLElement;
  private readonly id: string;
  private readonly screen = h("div", { class: "screen" });
  private readonly text = h("p", { class: "hint" });
  private readonly retry = button("Connect again", () => this.connect(), { hidden: true });
  /** The way to the buttons of the chat, which are easier on a phone than the keys. */
  private readonly question: HTMLElement;
  private readonly observer = new ResizeObserver(() => this.fit?.fit());
  private terminal: Terminal | undefined;
  private past: Past | undefined;
  private fit: FitAddon | undefined;
  private socket: WebSocket | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private prepareTimer: ReturnType<typeof setTimeout> | undefined;
  private isClosed = false;
  private status: SessionView["status"] | undefined;
  /** The status at the last try to connect, or the last one without a terminal. */
  private last: SessionView["status"] | undefined;

  constructor(id: string) {
    this.id = id;
    const keys = KEYS.map(([label, name, data]) => {
      const key = h("button", { type: "button", "aria-label": name, onclick: () => this.terminal?.input(data) }, label);
      // The phone keyboard closes if the terminal loses the focus.
      key.onpointerdown = (event) => event.preventDefault();
      return key;
    });
    this.question = h("div", { class: "control", hidden: true }, h("p", {}, "This worker waits for you."), h("a", { class: "button", href: `#/s/${id}/chat` }, "Answer with buttons"));
    this.element = h("div", { class: "tab terminal" }, this.question, h("div", { class: "message" }, this.text, this.retry), this.screen, h("div", { class: "keys" }, ...keys));
    void this.load();
  }

  update(session: SessionView): void {
    const { role, status, dialog } = session;
    this.question.hidden = role !== "worker" || !dialog || !needsUser(session);
    this.status = status;
    if (!hasTerminal(status)) this.last = status;
    if (!this.socket && this.timer === undefined) this.follow();
  }

  /** Connects as soon as the session has a terminal. Until then, it says why there is none. */
  private follow(): void {
    if (!this.terminal) return;
    if (this.status === "queued") this.showMessage("This task waits for a free slot, so it has no terminal yet.");
    else if (shouldConnect(this.last, this.status)) this.connect();
  }

  close(): void {
    this.isClosed = true;
    clearTimeout(this.timer);
    clearTimeout(this.prepareTimer);
    this.observer.disconnect();
    this.socket?.close();
    this.past?.dispose();
    this.terminal?.dispose();
  }

  /** The other pages do not need xterm.js, so only this one loads it. */
  private async load(): Promise<void> {
    const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
    if (this.isClosed) return;
    // The style sheet has the colors of the page, also those around the terminal.
    const style = getComputedStyle(this.element);
    const { backgroundColor: background, color: foreground } = style;
    const fontFamily = style.getPropertyValue("--mono");
    const fontSize = innerWidth < NARROW_PX ? NARROW_FONT_PX : FONT_PX;
    // xterm.js measures the characters when it opens, so the font must be there before.
    const fonts = Promise.allSettled(FACES.map((face) => document.fonts.load(`${face} ${fontSize}px ${fontFamily}`)));
    const isLate = await Promise.race([fonts.then(() => false), new Promise<true>((resolve) => setTimeout(resolve, FONT_WAIT_MS, true))]);
    if (this.isClosed) return;
    const options = {
      fontFamily,
      // Without a "lineHeight": one above 1 leaves gaps in the vertical lines of a box.
      fontSize,
      scrollback: MAX_HISTORY_ROWS,
      theme: { background, foreground, cursor: foreground, selectionBackground: style.getPropertyValue("--selection") },
    };
    const terminal = new Terminal(options);
    this.fit = new FitAddon();
    terminal.loadAddon(this.fit);
    terminal.open(this.screen);
    this.fit.fit();
    const reader = new Terminal({ ...options, cols: terminal.cols, rows: terminal.rows });
    const past = new Past(this.id, reader, terminal);
    this.screen.append(past.element);
    reader.open(past.element);
    terminal.onData((input) => {
      if (isTyped(input)) past.close();
      this.send({ input });
    });
    const handleKey = (event: KeyboardEvent): boolean => {
      const page = pageOf(event);
      if (page !== undefined) {
        event.preventDefault();
        past.scrollPage(page);
        return false;
      }
      const bytes = bytesOf(event);
      if (bytes === undefined) return true;
      // xterm.js does not do this for a key that it does not handle. The browser would put a new line into its text field.
      event.preventDefault();
      if (bytes !== "") terminal.input(bytes);
      return false;
    };
    for (const each of [terminal, reader]) each.attachCustomKeyEventHandler(handleKey);
    terminal.attachCustomWheelEventHandler((event) => {
      if (terminal.modes.mouseTrackingMode !== "none") return true;
      if (!event.ctrlKey) past.turnWheel(event);
      // On the alternate screen, xterm.js would turn the wheel into arrow keys for Claude.
      return false;
    });
    terminal.onResize(({ cols, rows }) => this.send({ cols, rows }));
    this.observer.observe(this.screen);
    this.followFinger(terminal, past);
    this.openLinks(terminal);
    this.openLinks(reader);
    this.terminal = terminal;
    this.past = past;
    // The server says why a session that has exited has no terminal.
    if (this.status === "queued") this.follow();
    else this.connect();
    if (isLate) void fonts.then(() => this.measureAgain(terminal, reader));
  }

  private measureAgain(...terminals: Terminal[]): void {
    if (this.isClosed) return;
    for (const { options } of terminals) {
      // xterm.js measures only if the value changes.
      const { fontFamily } = options;
      options.fontFamily = "monospace";
      options.fontFamily = fontFamily;
    }
    this.fit?.fit();
  }

  /** tmux passes on only the text of a link, so the page looks for URLs in the text. */
  private openLinks(terminal: Terminal): void {
    let down: MouseEvent | undefined;
    this.screen.addEventListener("mousedown", (event) => (down = event), { capture: true });
    // From version 3.8, tmux takes the mouse. On a Mac, Option then selects text, as Shift does on other systems.
    // Without tmux at the mouse, Option selects a block, so the option is not always on.
    const selectWithOption = () => (terminal.options.macOptionClickForcesSelection = terminal.modes.mouseTrackingMode !== "none");
    this.screen.addEventListener("mousedown", selectWithOption, { capture: true });
    const activate = (event: MouseEvent, url: string) => {
      const isDrag = !down || Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) > DRAG_PX;
      if (event.button !== 0 || isDrag || terminal.hasSelection()) return;
      window.open(url, "_blank", "noopener,noreferrer");
    };
    terminal.registerLinkProvider({
      provideLinks: (y, callback) => {
        const first = Math.max(0, y - 1 - LINK_ROWS);
        const links = findLinks(readRows(terminal, first, y + LINK_ROWS), terminal.cols).filter(({ row }) => first + row === y - 1);
        callback(links.map(({ url, start, end }): ILink => ({ text: url, range: { start: { x: start + 1, y }, end: { x: end, y } }, activate })));
      },
    });
  }

  /** xterm.js scrolls with a wheel, but not with a finger. */
  private followFinger(terminal: Terminal, past: Past): void {
    let y = 0;
    const start = ({ touches }: TouchEvent) => (y = touches[0]?.clientY ?? y);
    const move = ({ touches }: TouchEvent) => {
      const height = this.screen.clientHeight / terminal.rows;
      const lines = Math.trunc((y - (touches[0]?.clientY ?? y)) / height);
      if (lines !== 0) past.scrollLines(lines);
      y -= lines * height;
    };
    this.screen.addEventListener("touchstart", start, { passive: true });
    this.screen.addEventListener("touchmove", move, { passive: true });
  }

  private connect(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const { terminal } = this;
    if (!terminal || this.isClosed) return;
    this.last = this.status;
    this.showMessage("");
    const query = new URLSearchParams({ session: this.id, cols: String(terminal.cols), rows: String(terminal.rows) });
    const socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/terminal?${query}`);
    this.socket = socket;
    socket.onopen = () => {
      terminal.reset();
      // This screen has no scrollback. `Past` has the rows that leave it, because those from the live output are not complete.
      terminal.write("\x1b[?1049h");
      // On a phone, the focus would open the keyboard over half of the screen.
      if (matchMedia("(hover: hover)").matches) terminal.focus();
    };
    socket.onmessage = ({ data }) => {
      terminal.write(data);
      this.prepareTimer ??= setTimeout(() => this.past?.prepare(), PREPARE_MS);
    };
    socket.onclose = ({ code, reason }) => {
      this.socket = undefined;
      if (this.isClosed) return;
      if (code === ENDED) {
        this.showMessage(reason, true);
        // The session can have started while the server refused.
        return this.follow();
      }
      this.showMessage("The connection is lost. orc connects again.");
      this.timer = setTimeout(() => this.connect(), RETRY_MS);
    };
  }

  private send(message: TerminalInput): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private showMessage(text: string, canRetry = false): void {
    this.text.textContent = text;
    this.retry.hidden = !canRetry;
  }
}

/** Reads rows of the buffer. The end is exclusive. */
function readRows({ buffer: { active }, cols }: Terminal, start: number, end: number): Row[] {
  const rows: Row[] = [];
  for (let y = start; y < Math.min(end, active.length); y++) {
    const line = active.getLine(y)!;
    let text = "";
    for (let x = 0; x < cols; x++) {
      const cell = line.getCell(x);
      // The second cell of a Chinese character has no width.
      const characters = cell?.getChars() || (cell?.getWidth() === 0 ? OTHER : " ");
      text += characters.length === 1 ? characters : OTHER;
    }
    rows.push({ text, isWrapped: line.isWrapped });
  }
  return rows;
}
