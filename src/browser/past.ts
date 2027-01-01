import type { Terminal } from "@xterm/xterm";
import type { RowsView } from "../web/api.ts";
import { addNotice, query } from "./client.ts";
import { h } from "./dom.ts";
import { Rows } from "./rows.ts";

/** While the user reads, new output shows after this time. */
const REFRESH_MS = 500;
/** After a sleep of the computer, a connection can be dead without an error. Then the next scroll uses a new one. */
const TIMEOUT_MS = 10_000;
const RELEASES = ["pointerup", "pointercancel"] as const;

/**
 * The terminal above the live one, with the history of tmux. It opens when the user scrolls up, and closes at the end of the
 * rows or with a key. The live terminal below it goes on.
 */
export class Past {
  readonly element = h("div", { class: "past" });
  private readonly session: string;
  private readonly terminal: Terminal;
  private readonly live: Terminal;
  private readonly rows: Rows;
  private isOpen = false;
  private isLoading = false;
  /** True if tmux can have other rows than this terminal. */
  private isOld = true;
  /** True if the next answer would end the selection of the user. */
  private isHeld = false;
  private isPressed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** What the user did before the rows were there. */
  private waiting: (() => void)[] = [];
  /** Says that the history did not load. */
  private failure: HTMLElement | undefined;

  constructor(session: string, terminal: Terminal, live: Terminal) {
    this.session = session;
    this.terminal = terminal;
    this.live = live;
    this.rows = new Rows(terminal);
    terminal.onRender(() => this.closeAtEnd());
    terminal.onSelectionChange(() => {
      this.isHeld = false;
      this.refreshLater();
    });
    terminal.onData((input) => {
      this.close();
      live.input(input);
    });
    live.onWriteParsed(() => this.expire());
    live.onResize(({ cols, rows }) => {
      this.rows.resize(cols, rows);
      this.expire();
    });
    // The live terminal knows if the program wants a paste with marks around it. Without them, each new line is an Enter.
    const paste = (event: ClipboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      live.paste(event.clipboardData?.getData("text/plain") ?? "");
    };
    this.element.addEventListener("paste", paste, { capture: true });
    // Not "mousedown", because the scrollbar of xterm.js stops that one.
    this.element.addEventListener("pointerdown", () => (this.isPressed = true), { capture: true });
    for (const name of RELEASES) addEventListener(name, this.release);
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const name of RELEASES) removeEventListener(name, this.release);
    this.isOpen = false;
    this.waiting = [];
    this.failure?.remove();
    this.terminal.dispose();
  }

  /** Gets the history before the user asks for it. Then the first scroll up needs at most the rows that are new since then. */
  prepare(): void {
    void this.load();
  }

  /** Scrolls by so many lines. A number below 0 goes up. */
  scrollLines(lines: number): void {
    this.scroll(lines < 0, () => this.terminal.scrollLines(lines));
  }

  scrollPage(direction: -1 | 1): void {
    this.scrollLines(direction * (this.terminal.rows - 1));
  }

  /** A turn of the wheel over the live terminal. xterm.js decides how far it goes, as for each later one. */
  turnWheel(event: WheelEvent): void {
    const target = this.element.querySelector(".xterm-scrollable-element");
    this.scroll(event.deltaY < 0, () => target?.dispatchEvent(new WheelEvent("wheel", event)));
  }

  close(): void {
    this.waiting = [];
    if (!this.isOpen) return;
    this.isOpen = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    const hadFocus = this.element.contains(document.activeElement);
    this.element.classList.remove("open");
    this.terminal.clearSelection();
    this.terminal.scrollToBottom();
    if (hadFocus) this.live.focus();
  }

  private scroll(isUp: boolean, move: () => void): void {
    if (this.isOpen) return move();
    // The live terminal is the end of the rows.
    if (!isUp && this.waiting.length === 0) return;
    this.waiting.push(move);
    void this.load();
  }

  private async load(): Promise<void> {
    if (this.isLoading) return;
    this.isLoading = true;
    try {
      if (this.isOld) {
        this.isOld = false;
        const { size, mark } = this.rows.known;
        const answer = await query<RowsView>("rows", { session: this.session, size: String(size), mark }, AbortSignal.timeout(TIMEOUT_MS));
        if (!(await this.rows.take(answer))) this.isOld = this.isHeld = true;
        this.failure?.remove();
      }
    } catch (error) {
      // The rows from before are still good, and the next output of tmux or the next scroll up tries again.
      this.isOld = this.isHeld = true;
      // Without this, a scroll up would do nothing and say nothing. One turn of the wheel is many scrolls.
      if (this.waiting.length > 0 && !this.failure?.isConnected) this.failure = addNotice(`The history did not load: ${(error as Error).message}. Scroll up to try again.`, true);
    } finally {
      this.isLoading = false;
    }
    for (const move of this.waiting.splice(0)) move();
    if (this.isOpen) return this.refreshLater();
    if (this.isAtEnd()) return;
    this.isOpen = true;
    this.element.classList.add("open");
    this.refreshLater();
  }

  private expire(): void {
    this.isOld = true;
    if (!this.terminal.hasSelection()) this.isHeld = false;
    this.refreshLater();
  }

  private refreshLater(): void {
    if (!this.isOpen || !this.isOld || this.isHeld || this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.load();
    }, REFRESH_MS);
  }

  private isAtEnd(): boolean {
    const { viewportY, baseY } = this.terminal.buffer.active;
    return viewportY >= baseY;
  }

  /** A selection stays until the user has copied it. */
  private closeAtEnd(): void {
    if (this.isOpen && !this.isPressed && this.isAtEnd() && !this.terminal.hasSelection()) this.close();
  }

  private readonly release = ({ pointerType }: PointerEvent): void => {
    if (!this.isPressed) return;
    this.isPressed = false;
    // A key then goes directly to the program, also one of an input method. On a phone, the focus would open the keyboard.
    if (pointerType === "mouse" && !this.terminal.hasSelection()) this.live.focus();
    this.closeAtEnd();
  };
}
