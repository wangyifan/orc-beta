import type { ChatUpdate, ConfigNews, ContextView, DomainView, MailView, Overview, ProposalView } from "../web/api.ts";
import { act, button, query, showNotice } from "./client.ts";
import { age, h, List } from "./dom.ts";
import { openNewMail } from "./forms.ts";
import { icon } from "./icons.ts";
import { labelOfName } from "./status.ts";

/** What the right side of the page shows. */
export interface View {
  element: HTMLElement;
  update?(overview: Overview): void;
  /** Present if the page shows the chat of a session. */
  chat?: { session: string; all: boolean; receive(update: ChatUpdate): void } | undefined;
  /** Gets how full the context window of the session is, or null if nobody knows. */
  showContext?(this: void, context: ContextView | null): void;
  /** Gets what the user has to do for the config. Only the page of the lead that drafts it has this. */
  showConfig?(this: void, news: ConfigNews): void;
  close?(): void;
}

export function homePage(): View {
  return { element: h("div", { class: "empty" }, h("p", {}, "Select a lead to talk to it.")) };
}

export function mailPage(domain: string): View {
  let domains: DomainView[] = [];
  const title = h("h1");
  // The bar can cut a long name.
  const showTitle = () => (title.title = title.textContent = `Mail for the lead of ${labelOfName(domain, domains)}`);
  showTitle();
  const items = h("div", { class: "items" });
  const empty = h("p", { class: "hint" }, "The inbox is empty. The daemon delivers mail when the lead is idle.");
  const list = new List<MailView & { sender: string }>(
    items,
    ({ id }) => id,
    ({ sender, subject, body, ts }) =>
      h("article", {}, h("header", {}, h("strong", {}, subject ?? "No subject"), h("span", {}, `from ${sender}`), age(ts)), h("pre", {}, body)),
  );
  const write = button("Write mail", () => openNewMail(domains.find(({ name }) => name === domain) ?? { name: domain }));
  return page(`#/s/${domain}/lead`, title, [write], empty, items, async (overview) => {
    domains = overview.domains;
    showTitle();
    const mail = await query<MailView[]>("mail", { domain });
    // The sender is "user", "orc" or a domain, and no domain can have one of the first two names.
    list.update(mail.map((message) => ({ ...message, sender: labelOfName(message.from, domains) })));
    empty.hidden = mail.length > 0;
  });
}

export function proposalsPage(): View {
  const items = h("div", { class: "items" });
  const empty = h("p", { class: "hint" }, "No proposals. A lead proposes a fact when all domains need it.");
  const load = async () => {
    const proposals = await query<ProposalView[]>("proposals");
    list.update(proposals);
    empty.hidden = proposals.length > 0;
  };
  const decide = (action: string, id: string) => async () => {
    if (await act("proposals", { action, id })) await load();
  };
  const list: List<ProposalView> = new List(
    items,
    ({ id }) => id,
    ({ id, description, text }) =>
      h(
        "article",
        {},
        h("header", {}, h("strong", {}, id), h("span", {}, description)),
        h("pre", {}, text),
        h("div", { class: "buttons" }, button("Reject", decide("reject", id)), button("Approve", decide("approve", id), { class: "primary" })),
      ),
  );
  return page("#/", h("h1", {}, "Proposals for the global memory"), [], empty, items, load);
}

/** A page that loads its content again after each change of the overview. */
function page(back: string, title: HTMLElement, tools: HTMLElement[], empty: HTMLElement, items: HTMLElement, load: (overview: Overview) => Promise<void>): View {
  empty.hidden = true;
  return {
    element: h("div", { class: "page" }, h("header", { class: "bar" }, backLink(back), title, ...tools), h("div", { class: "scroll" }, empty, items)),
    update: (overview) => void load(overview).catch((error: Error) => showNotice(error.message, true)),
  };
}

/** Only a narrow screen shows it. A wide screen shows the leads next to the page. */
export function backLink(href = "#/"): HTMLElement {
  return h("a", { class: "back", href, "aria-label": "Back" }, icon("back"));
}
