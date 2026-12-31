import assert from "node:assert/strict";
import { test } from "node:test";
import { inputBoxText } from "../src/screen.ts";

// Lines as `tmux capture-pane -e` prints them for Claude Code 2.1.358.
const RULE = `\x1b[38;5;244m${"─".repeat(80)}`;
const box = (content: string) => `● earlier output\n\n${RULE}\n\x1b[39m❯\u00a0${content}\n${RULE}\n  auto mode on\n`;

test("finds the text in the input box", () => {
  assert.equal(inputBoxText(box("my draft")), "my draft");
  assert.equal(inputBoxText(box("[Pasted text #1 +49 lines]")), "[Pasted text #1 +49 lines]");
});

test("an empty box and a dim placeholder have no text", () => {
  assert.equal(inputBoxText(box("")), "");
  assert.equal(inputBoxText(box('\x1b[2mTry "write a test"\x1b[0m\x1b[39m\x1b[49m')), "");
  assert.equal(inputBoxText(box("\x1b[2mPress up to edit queued messages")), "");
});

test("finds the box below a rule with the name from /rename", () => {
  const dashes = "─".repeat(67);
  // In a narrow window, a long name leaves no dash before it.
  for (const rule of [`${dashes} First Name ─`, "── 修复 登录 ─", " long name long name long name long name l… ─"]) {
    const screen = (content: string) => `● earlier output\n\n\x1b[38;5;244m${rule}\n\x1b[39m❯\u00a0${content}\n${RULE}\n  auto mode on\n`;
    assert.equal(inputBoxText(screen("")), "");
    assert.equal(inputBoxText(screen("my draft")), "my draft");
  }
  assert.equal(inputBoxText(`● a list ─ with a dash\n❯\u00a0old prompt\n${RULE}\n Trust this folder?\n\n ❯ No, exit\n`), undefined);
});

test("dialogs and a starting TUI have no box", () => {
  const trust = `${RULE}\n Trust this folder?\n\n ❯ No, exit\n   Yes, I trust this folder\n`;
  const permission = `${RULE}\n Bash command\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n`;
  for (const screen of [trust, permission, "", "$ claude\n"]) assert.equal(inputBoxText(screen), undefined);
});

test("ignores an earlier prompt above the box", () => {
  assert.equal(inputBoxText(`${RULE}\n❯\u00a0old prompt\n\n${box("")}`), "");
});
