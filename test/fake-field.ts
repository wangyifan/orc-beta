import { Tmux } from "../src/tmux.ts";

const RULE = "─".repeat(100);
const DASHES = "╌".repeat(100);
const HEIGHT = 50;
/** Claude Code takes this many keys at once for a paste. */
const PASTE = 64;

/** The question about a plan in a fake Claude Code, with a text field that works like the real one of version 2.1.358. */
export class FakeField {
  text = "";
  /** The index of the marked option. */
  cursor = 0;
  /** The number of each answer that Claude got, and the text that came with it. */
  readonly sent: string[] = [];
  readonly keys: string[] = [];
  /** Changes a pasted text. */
  change = (text: string): string => text;
  takesEnter = true;
  /** Runs for an Enter that sends nothing. */
  onEnter = (): void => {};
  /** Takes no key any more. */
  isDead = false;
  /** Another screen, in place of the plan. */
  other: string | undefined;
  private readonly idle: string;
  private buffer = "";

  constructor(idle: string) {
    this.idle = idle;
  }

  readonly tmux = new Tmux(async ([, , ...args], { input }) => {
    if (args[0] === "load-buffer") this.buffer = input ?? "";
    if (args[0] === "paste-buffer" && this.cursor === 2 && !this.other) this.text += this.change(this.buffer);
    const at = args.indexOf("send-keys");
    if (at >= 0) this.press(args.slice(at + 3));
    return { code: 0, stdout: args[0] === "capture-pane" ? this.screen() : "", stderr: "" };
  });

  private press(keys: string[]): void {
    this.keys.push(...keys);
    if (this.isDead || this.other !== undefined) return;
    if (keys.length >= PASTE) this.text += "\x15";
    else for (const key of keys) this.pressOne(key);
  }

  private pressOne(key: string): void {
    const inField = this.cursor === 2;
    if (key === "Up" || key === "Down") this.cursor = Math.min(2, Math.max(0, this.cursor + (key === "Up" ? -1 : 1)));
    else if (key === "C-u" && inField) this.text = this.text.endsWith("\n") ? this.text.slice(0, -1) : this.text.replace(/.*$/, "");
    else if (key === "Enter" && !this.takesEnter) this.onEnter();
    else if (key === "Enter" && !(inField && this.text === "")) this.send(this.cursor);
    else if (/^\d$/.test(key) && inField) this.text += key;
    else if (key === "3" && this.text === "") this.cursor = 2;
    else if (/^\d$/.test(key)) this.send(Number(key) - 1);
  }

  /** The text goes out with each answer. */
  private send(option: number): void {
    this.sent.push(`${option + 1}: ${this.text}`);
    this.other = this.idle;
  }

  private screen(): string {
    if (this.other !== undefined) return this.other;
    const mark = (option: number) => (option === this.cursor ? " ❯ " : "   ");
    const wrapped = this.text.split("\n").flatMap((line) => line.match(/.{1,90}/g) ?? [""]);
    const field = this.text === "" ? ["\x1b[2mTell Claude what to change\x1b[0m"] : wrapped;
    const lines = [
      ...[RULE, " Ready to code?", " Here is Claude's plan:", "", DASHES, " Rename a to b", DASHES, "", RULE, " Would you like to proceed?", ""],
      ...[`${mark(0)}1. Yes, and use auto mode`, `${mark(1)}2. Yes, manually approve edits`],
      ...field.map((line, i) => (i === 0 ? `${mark(2)}3. ${line}` : `      ${line}`).trimEnd()),
      "      shift+tab to approve with this feedback",
    ];
    const keys = " ctrl+g to edit in Vim · ~/.claude/…/lucky-forging-crystal-of-52374148.md · esc to cancel";
    const hidden = lines.length + 2 - HEIGHT;
    const shown = hidden > 0 ? [...lines.slice(hidden + 1), ` ↑ ${hidden + 1} more lines`, keys] : [...lines, "", keys];
    return `${shown.join("\n")}\n`;
  }
}
