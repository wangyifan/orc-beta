/** Ctrl+J. Claude Code puts a new line into its input box, and does not send. */
const NEW_LINE = "\n";
/** The key code of each key that an input method takes. Safari ends a composition before the event of its last key. */
const INPUT_METHOD = 229;

export type Key = Pick<KeyboardEvent, "type" | "key" | "keyCode" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey" | "isComposing">;

/**
 * Returns what a key event sends to the terminal in place of the bytes of xterm.js, which are the same for Enter and
 * Shift+Enter. An empty text sends nothing, and undefined leaves the event to xterm.js. It has no DOM, so that a test can run it.
 */
export function bytesOf({ type, key, keyCode, shiftKey, ctrlKey, altKey, metaKey, isComposing }: Key): string | undefined {
  if (key !== "Enter" || !shiftKey || ctrlKey || altKey || metaKey) return undefined;
  if (isComposing || keyCode === INPUT_METHOD) return undefined;
  // One press has up to three events, and xterm.js would also send "\r" for "keypress".
  return type === "keydown" ? NEW_LINE : "";
}

/** Returns the direction for Shift+Page Up and Shift+Page Down, which scroll the terminal. */
export function pageOf({ type, key, shiftKey, ctrlKey, altKey, metaKey }: Key): -1 | 1 | undefined {
  if (type !== "keydown" || !shiftKey || ctrlKey || altKey || metaKey) return undefined;
  return key === "PageUp" ? -1 : key === "PageDown" ? 1 : undefined;
}

/**
 * True for the press of Escape that stops the turn. Whoever has used the key before has called `preventDefault`: a menu,
 * a drag or a preview. In an input method, Escape ends the composition. A held key counts one time, also if its first
 * event has closed something else. It has no DOM, so that a test can run it.
 */
export function isStopKey(event: Omit<Key, "type"> & Pick<KeyboardEvent, "repeat" | "defaultPrevented">): boolean {
  const { key, keyCode, shiftKey, ctrlKey, altKey, metaKey, isComposing, repeat, defaultPrevented } = event;
  if (key !== "Escape" || isComposing || keyCode === INPUT_METHOD) return false;
  return !shiftKey && !ctrlKey && !altKey && !metaKey && !repeat && !defaultPrevented;
}

/**
 * Says what a key does while the list of leads is open at the text field of the chat. Enter with Ctrl or Cmd also picks, so
 * that no key sends the message before the user has seen who gets it. In an input method, all keys belong to the
 * composition. Undefined leaves the key to the field.
 */
export function listActionOf(event: Omit<Key, "type">): "up" | "down" | "pick" | "close" | undefined {
  const { key, keyCode, shiftKey, ctrlKey, altKey, metaKey, isComposing } = event;
  if (isComposing || keyCode === INPUT_METHOD || shiftKey || altKey) return undefined;
  if (key === "Enter") return "pick";
  if (ctrlKey || metaKey) return undefined;
  return key === "ArrowUp" ? "up" : key === "ArrowDown" ? "down" : key === "Tab" ? "pick" : key === "Escape" ? "close" : undefined;
}

/**
 * Says what a key does in the text field of the chat: "send", or "nothing" for a held key, so that one press sends one
 * prompt. Undefined leaves the key to the browser, which adds a new line for Shift+Enter.
 * `isTouch` is true for a device without a mouse. There, Enter alone is a new line too, because the keyboard of a phone
 * has no easy Shift+Enter. The button sends.
 */
export function chatActionOf(event: Omit<Key, "type"> & Pick<KeyboardEvent, "repeat">, isTouch: boolean): "send" | "nothing" | undefined {
  const { key, keyCode, shiftKey, ctrlKey, altKey, metaKey, repeat, isComposing } = event;
  if (key !== "Enter" || isComposing || keyCode === INPUT_METHOD) return undefined;
  if (!ctrlKey && !metaKey && (shiftKey || altKey || isTouch)) return undefined;
  return repeat ? "nothing" : "send";
}
