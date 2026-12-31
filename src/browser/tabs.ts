/** The parts of the page of a session: the name in the address and the label. */
export const TABS = [["chat", "Chat"], ["terminal", "Terminal"], ["changes", "Changes"], ["board", "Board"]] as const;

/**
 * Picks the tab for an address. A link to a session names no tab: a lead then opens with the tab that this browser
 * showed last for it, and a worker with its terminal. A session that does not run has no terminal, only the chat.
 * `isRunning` is undefined if the page does not know the session yet. A worker then gets no tab, so ask again later.
 */
export function chooseTab(domain: string, session: string, named: string, isRunning: boolean | undefined): string | undefined {
  if (session !== "lead") {
    if (named) return named;
    return isRunning === undefined ? undefined : isRunning ? "terminal" : "chat";
  }
  const key = `tab:${domain}`;
  if (named) localStorage.setItem(key, named);
  // The button that starts a lead is in the chat.
  return named || (isRunning !== false && localStorage.getItem(key)) || "chat";
}
