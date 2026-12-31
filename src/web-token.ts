import { lstatSync } from "node:fs";
import type { ReadStream } from "node:tty";
import type { Context } from "./commands.ts";
import { OrcError, UsageError } from "./errors.ts";
import { MIN_LENGTH, randomSecret, readToken, writeToken } from "./web/auth.ts";

/** The terminal of the user. Tests pass a stand-in. */
export interface Terminal {
  input: Pick<ReadStream, "isTTY" | "setRawMode" | "setEncoding" | "on" | "off" | "resume" | "pause">;
  output: { isTTY?: boolean; write: (text: string) => unknown };
}

/** orc web-token: asks the user for the password of the page, and writes it. */
export async function runWebToken(args: string[], { config, env, print }: Context, terminal: Terminal = { input: process.stdin, output: process.stdout }): Promise<void> {
  const { web, home, scope } = config;
  if (args.length === 1 && args[0] === "--status") {
    const hasLogin = readToken(web, home) !== undefined;
    return print(hasLogin ? `The page has a login. The token is in ${web.tokenFile}` : 'The page has no login: each program and each user of this computer can use it. "make web-token" adds one.');
  }
  if (args.length > 0) throw new UsageError("expected no arguments: a password there would stay in the history of the shell");
  if (scope !== undefined || env.ORC_DOMAIN) throw new OrcError("only the user can set the login of the page");
  // With a pipe, a program would choose the password, or the random one would land in a file.
  if (!terminal.input.isTTY || !terminal.output.isTTY) throw new OrcError("this command needs a terminal, because you type the password there");

  const keyboard = new Keyboard(terminal);
  let password: string;
  try {
    // Also a wrong or empty file, because the page does not open with it either.
    if (lstatSync(web.tokenFile, { throwIfNoEntry: false })) {
      const answer = await keyboard.ask(`The page has a token already, in ${web.tokenFile}. A new one logs all browsers out.\nReplace it? [y/N] `, true);
      if (!/^y(es)?$/i.test(answer)) throw new OrcError("nothing was changed");
    }
    password = await askPassword(keyboard, print);
  } finally {
    keyboard.close();
  }
  const isRandom = password === "";
  if (isRandom) password = randomSecret();
  writeToken(web, home, password);
  if (isRandom) print(`\nThis is the login of the page:\n\n  ${password}\n\norc shows it only now. To see it again, run: cat ${web.tokenFile}`);
  else print(`\nYour password is the login of the page now. It is in ${web.tokenFile}, and only you can read this file.`);
  print("The login gives full control of your agents, and so of your user account.");
  // make sets this variable for its commands, and scripts/maintain.sh restarts the page after this one.
  if (!env.MAKELEVEL) print('A page that is open now stays open until "make restart-web".');
}

/** Returns "" for a random one. */
async function askPassword(keyboard: Keyboard, print: Context["print"]): Promise<string> {
  for (;;) {
    const password = (await keyboard.ask(`Type a password for the page (at least ${MIN_LENGTH} characters), or press Enter for a random one: `)).trim();
    if (password === "") return "";
    const problem = findProblem(password);
    if (problem !== undefined) print(`${problem} Try again.`);
    else if ((await keyboard.ask("Type it again: ")).trim() === password) return password;
    else print("The two are not the same. Try again.");
  }
}

function findProblem(password: string): string | undefined {
  // The last one stands for bytes that are no text.
  if (/[\p{Cc}\p{Zl}\p{Zp}\ufffd]/u.test(password)) return "The password has a character that a browser cannot send, for example from an arrow key.";
  if (password.length < MIN_LENGTH) return `The password has only ${password.length} characters.`;
  return undefined;
}

/** Reads lines from a terminal without showing them. What comes after the end of a line belongs to the next question. */
class Keyboard {
  private readonly terminal: Terminal;
  private typed = "";
  private wake = () => {};
  private isClosed = false;
  private readonly onData = (data: string) => {
    this.typed += data;
    this.wake();
  };
  private readonly onEnd = () => {
    this.isClosed = true;
    this.wake();
  };

  constructor(terminal: Terminal) {
    this.terminal = terminal;
    const { input } = terminal;
    // From now on, the terminal itself shows nothing.
    input.setRawMode(true);
    input.setEncoding("utf8");
    input.on("data", this.onData).on("end", this.onEnd);
    input.resume();
  }

  close(): void {
    const { input } = this.terminal;
    input.off("data", this.onData).off("end", this.onEnd);
    input.setRawMode(false);
    input.pause();
  }

  async ask(question: string, isShown = false): Promise<string> {
    const { output } = this.terminal;
    output.write(question);
    let line: string[] = [];
    for (;;) {
      const key = await this.readKey();
      if (key === "\r" || key === "\n") break;
      if (key === undefined || key === "\x03" || key === "\x04") {
        output.write("\n");
        throw new OrcError("nothing was changed");
      }
      if (key === "\x7f" || key === "\b") {
        if (line.pop() !== undefined && isShown) output.write("\b \b");
      } else if (key === "\x15") {
        if (isShown) output.write("\b \b".repeat(line.length));
        line = [];
      } else {
        line.push(key);
        // Only for "y" or "n".
        if (isShown) output.write(key);
      }
    }
    output.write("\n");
    return line.join("");
  }

  /** Returns undefined if the terminal is gone. */
  private async readKey(): Promise<string | undefined> {
    while (this.typed === "") {
      if (this.isClosed) return undefined;
      await new Promise<void>((resolve) => (this.wake = resolve));
    }
    const [key = ""] = this.typed;
    this.typed = this.typed.slice(key.length);
    return key;
  }
}
