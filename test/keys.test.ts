import assert from "node:assert/strict";
import { test } from "node:test";
import { bytesOf, chatActionOf, isStopKey, type Key, listActionOf, pageOf } from "../src/browser/keys.ts";

const ENTER: Key = { type: "keydown", key: "Enter", keyCode: 13, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, isComposing: false };
const SHIFT_ENTER: Key = { ...ENTER, shiftKey: true };

test("Shift+Enter sends one new line for its three events", () => {
  assert.deepEqual(["keydown", "keypress", "keyup"].map((type) => bytesOf({ ...SHIFT_ENTER, type })), ["\n", "", ""]);
});

test("Enter alone and with another modifier stays with xterm.js", () => {
  for (const type of ["keydown", "keypress", "keyup"]) {
    assert.equal(bytesOf({ ...ENTER, type }), undefined);
    for (const modifier of ["ctrlKey", "altKey", "metaKey"]) {
      assert.equal(bytesOf({ ...ENTER, type, [modifier]: true }), undefined, modifier);
      assert.equal(bytesOf({ ...SHIFT_ENTER, type, [modifier]: true }), undefined, `Shift and ${modifier}`);
    }
  }
});

test("another key with Shift stays with xterm.js", () => {
  for (const [key, keyCode] of [["Tab", 9], ["A", 65], ["Shift", 16], ["ArrowUp", 38]] as const) {
    assert.equal(bytesOf({ ...SHIFT_ENTER, key, keyCode }), undefined, key);
  }
});

test("Shift+Enter belongs to the input method while a composition is open", () => {
  assert.equal(bytesOf({ ...SHIFT_ENTER, keyCode: 229, isComposing: true }), undefined);
  assert.equal(bytesOf({ ...SHIFT_ENTER, isComposing: true }), undefined);
  assert.equal(bytesOf({ ...SHIFT_ENTER, keyCode: 229 }), undefined, "Safari, after the end of the composition");
});

test("only Shift with Page Up or Page Down scrolls the terminal", () => {
  const up = { ...SHIFT_ENTER, key: "PageUp", keyCode: 33 };
  assert.deepEqual([pageOf(up), pageOf({ ...up, key: "PageDown" }), pageOf({ ...up, type: "keyup" }), pageOf(SHIFT_ENTER)], [-1, 1, undefined, undefined]);
  for (const modifier of ["ctrlKey", "altKey", "metaKey"]) assert.equal(pageOf({ ...up, [modifier]: true }), undefined, modifier);
  assert.equal(pageOf({ ...up, shiftKey: false }), undefined);
});

const CHAT_ENTER = { ...ENTER, repeat: false };

test("in the chat, Enter alone and with Ctrl or Cmd sends, and Shift+Enter is a new line", () => {
  assert.equal(chatActionOf(CHAT_ENTER, false), "send");
  for (const modifier of ["ctrlKey", "metaKey"]) assert.equal(chatActionOf({ ...CHAT_ENTER, [modifier]: true }, false), "send", modifier);
  assert.equal(chatActionOf({ ...CHAT_ENTER, shiftKey: true }, false), undefined);
  assert.equal(chatActionOf({ ...CHAT_ENTER, altKey: true }, false), undefined);
  assert.equal(chatActionOf({ ...CHAT_ENTER, shiftKey: true, altKey: true }, false), undefined);
  assert.equal(chatActionOf({ ...CHAT_ENTER, key: "a", keyCode: 65 }, false), undefined);
});

test("in the chat, a held key sends one prompt", () => {
  for (const modifiers of [{}, { ctrlKey: true }, { metaKey: true }]) {
    assert.equal(chatActionOf({ ...CHAT_ENTER, ...modifiers, repeat: true }, false), "nothing", JSON.stringify(modifiers));
  }
  assert.equal(chatActionOf({ ...CHAT_ENTER, shiftKey: true, repeat: true }, false), undefined, "Shift+Enter adds more lines");
});

test("in the chat, no key sends while a composition is open", () => {
  for (const modifiers of [{}, { shiftKey: true }, { ctrlKey: true }, { metaKey: true }]) {
    const event = { ...CHAT_ENTER, ...modifiers };
    const name = JSON.stringify(modifiers);
    for (const isTouch of [false, true]) {
      assert.equal(chatActionOf({ ...event, keyCode: 229, isComposing: true }, isTouch), undefined, name);
      assert.equal(chatActionOf({ ...event, isComposing: true }, isTouch), undefined, name);
      assert.equal(chatActionOf({ ...event, keyCode: 229 }, isTouch), undefined, `Safari, ${name}`);
    }
  }
});

test("in the chat on a phone, Enter is a new line, also with the Shift that an iPhone reports for Enter alone", () => {
  assert.equal(chatActionOf(CHAT_ENTER, true), undefined);
  assert.equal(chatActionOf({ ...CHAT_ENTER, repeat: true }, true), undefined);
  assert.equal(chatActionOf({ ...CHAT_ENTER, shiftKey: true }, true), undefined);
  for (const modifier of ["ctrlKey", "metaKey"]) assert.equal(chatActionOf({ ...CHAT_ENTER, [modifier]: true }, true), "send", modifier);
});

test("the keys of the open list of leads", () => {
  const actionOf = (key: string, more = {}) => listActionOf({ key, keyCode: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, ...more });
  assert.deepEqual(["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape", "a", "ArrowLeft", "toString"].map((key) => actionOf(key)), ["up", "down", "pick", "pick", "close", undefined, undefined, undefined]);
  // Otherwise it would send before the user has seen who gets the message.
  assert.deepEqual([actionOf("Enter", { ctrlKey: true }), actionOf("Enter", { metaKey: true })], ["pick", "pick"]);
  for (const key of ["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"]) {
    for (const more of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }]) assert.equal(actionOf(key, more), undefined, key);
  }
});

test("Escape stops the turn, but not if it is held, has a modifier, or something else has used it", () => {
  const escape = { ...ENTER, key: "Escape", keyCode: 27, repeat: false, defaultPrevented: false };
  assert.equal(isStopKey(escape), true);
  for (const change of ["repeat", "defaultPrevented", "isComposing", "shiftKey", "ctrlKey", "altKey", "metaKey"]) {
    assert.equal(isStopKey({ ...escape, [change]: true }), false, change);
  }
  // Safari ends a composition before the event of its last key.
  assert.equal(isStopKey({ ...escape, keyCode: 229 }), false);
  assert.equal(isStopKey({ ...escape, key: "Enter", keyCode: 13 }), false);
});
