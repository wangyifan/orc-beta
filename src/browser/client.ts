import type { ActionResult, ChatQuote, ErrorResult, UploadResult } from "../web/api.ts";
import { h } from "./dom.ts";
import { icon } from "./icons.ts";

export async function query<T>(name: string, input: Record<string, string> = {}, signal?: AbortSignal): Promise<T> {
  return read<T>(await fetch(`/api/${name}?${new URLSearchParams(input)}`, { signal: signal ?? null }));
}

type Input = Record<string, string | string[] | ChatQuote[]>;
type Content = (Node | string)[];

/** Runs an orc command and returns its output. */
export async function run(name: string, input: Input): Promise<string[]> {
  return (await read<ActionResult>(await fetch(`/api/${name}`, { method: "POST", body: JSON.stringify(input) }))).output;
}

/** Saves a file for the next prompt of a session. Returns its name on the server. */
export async function upload(session: string, file: File): Promise<string> {
  const query = new URLSearchParams({ session, name: file.name });
  return (await read<UploadResult>(await fetch(`/api/upload?${query}`, { method: "POST", body: file }))).file;
}

/** Runs an orc command and shows its output or its error. Returns false after an error. */
export async function act(name: string, input: Input, isQuiet = false): Promise<boolean> {
  try {
    showOutput(await run(name, input), isQuiet);
    return true;
  } catch (error) {
    showNotice((error as Error).message, true);
    return false;
  }
}

/**
 * Shows the first line and the warnings of the output of a command. A quiet action shows only warnings, because
 * the page itself shows the result.
 */
export function showOutput(output: string[], isQuiet = false): void {
  showNotice(output.filter((line, i) => (i === 0 && !isQuiet) || line.startsWith("warning:")).join("\n"));
}

async function read<T>(response: Response): Promise<T> {
  if (response.status === 401) location.href = "/login";
  const value = (await response.json()) as T | ErrorResult;
  if (!response.ok) throw new Error((value as ErrorResult).error);
  return value as T;
}

/** A button that runs once at a time. */
export function button(label: string, run: () => Promise<unknown> | void, props: Record<string, unknown> = {}): HTMLButtonElement {
  const element = h("button", { type: "button", ...props }, label);
  element.addEventListener("click", async () => {
    element.disabled = true;
    try {
      await run();
    } finally {
      element.disabled = false;
    }
  });
  return element;
}

/** The less common actions of a page, behind one button. */
export function menu(...items: HTMLElement[]): HTMLElement {
  return h("details", { class: "menu" }, h("summary", { "aria-label": "More actions", title: "More actions" }, icon("more")), h("div", {}, ...items));
}

/** A click on an item or next to the menu closes it. */
export function closeMenus({ target }: Event): void {
  for (const element of document.querySelectorAll<HTMLDetailsElement>(".menu[open]")) {
    if (!element.querySelector("summary")?.contains(target as Node)) element.open = false;
  }
}

/** Escape closes an open menu, and then does nothing else. */
export function closeMenusWithKey(event: KeyboardEvent): void {
  const menus = document.querySelectorAll<HTMLDetailsElement>(".menu[open]");
  if (event.key !== "Escape" || menus.length === 0) return;
  event.preventDefault();
  for (const element of menus) {
    // Otherwise the focus would be in a part that nobody sees.
    if (element.contains(document.activeElement)) element.querySelector("summary")?.focus();
    element.open = false;
  }
}

const NOTICE_MS = 4_000;
/** Enough time to click on the link in a notice. */
export const LINK_NOTICE_MS = 10_000;
const notices = h("div", { class: "notices", role: "status" });
document.body.append(notices);

export function showNotice(content: string | Content, isError = false, time = NOTICE_MS): void {
  if (content !== "") addNotice(content, isError, time);
}

/** The same as `showNotice`, for a caller that removes the notice itself. */
export function addNotice(content: string | Content, isError: boolean, time = NOTICE_MS): HTMLElement {
  const close = h("button", { type: "button", "aria-label": "Close" }, icon("close"));
  const notice = h("div", { class: isError ? "notice error" : "notice" }, h("p", {}, ...[content].flat()), close);
  close.onclick = () => notice.remove();
  // A link has done its work after a click.
  for (const link of notice.querySelectorAll("a")) link.onclick = () => notice.remove();
  notices.append(notice);
  // An error stays until the user has read it.
  if (isError) return notice;
  // Nor does a notice go away under the mouse.
  const end = () => (notice.matches(":hover, :focus-within") ? setTimeout(end, 1_000) : notice.remove());
  setTimeout(end, time);
  return notice;
}
