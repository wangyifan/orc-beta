import { Tmux } from "../src/tmux.ts";

const RULE = "─".repeat(40);
const DIALOG = `${RULE}\n Trust this folder?\n ❯ No, exit\n`;

/** A fake Claude TUI. `box` is undefined while a dialog is open. */
export class FakeTui {
  box: string | undefined = "";
  /** The screen, as long as a dialog is open. */
  dialog: string | undefined;
  takesPaste = true;
  takesEnter = true;
  readonly log: string[] = [];
  private buffer = "";

  readonly tmux = new Tmux(async ([, , ...args], { input }) => {
    if (args[0] === "capture-pane") {
      const screen = this.dialog ?? (this.box === undefined ? DIALOG : `${RULE}\n❯\u00a0${this.box.split("\n")[0]}\n${RULE}\n`);
      return { code: 0, stdout: screen, stderr: "" };
    }
    this.log.push(args.join(" "));
    if (args[0] === "load-buffer") this.buffer = input ?? "";
    if (args[0] === "paste-buffer" && this.takesPaste) this.box += this.buffer;
    if (args.at(-1) === "Enter" && this.takesEnter) this.box = "";
    return { code: 0, stdout: "", stderr: "" };
  });
}
