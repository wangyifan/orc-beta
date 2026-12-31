import type { DomainView, Overview, SessionView } from "../web/api.ts";
import { CONFIG_LEAD } from "../web/shared.ts";
import { Avatar } from "./avatar.ts";
import { BoardTab } from "./board.ts";
import { boardsOf, countPosts } from "./board-texts.ts";
import { ChangesTab } from "./changes.ts";
import { ChatTab } from "./chat.ts";
import { act, button, menu } from "./client.ts";
import { Columns } from "./columns.ts";
import { ContextMeter } from "./context.ts";
import { age, h } from "./dom.ts";
import { DraftPanel } from "./draft-panel.ts";
import { ReplaceLeader } from "./handoff.ts";
import { backLink, type View } from "./pages.ts";
import { activityText, count, domainLabel, domainLabelWithId, isTaken, labelOf, leadOf, statusClass, tasksText } from "./status.ts";
import { TABS } from "./tabs.ts";
import { TerminalTab } from "./terminal.ts";

/** A part of the page of a session. */
export interface Tab {
  element: HTMLElement;
  /** A button for the header of the page. */
  control?: HTMLElement;
  update?(session: SessionView, domain: DomainView, overview: Overview): void;
  /** The session does not exist any more. */
  lost?(): void;
  close?(): void;
  /** Runs a change of the height of the tab. */
  resize?(change: () => void): void;
}

/** The page of one session. */
export class SessionPage implements View {
  readonly element = h("div", { class: "page" });
  private readonly id: string;
  private readonly name = h("span");
  /** Absent for a lead. */
  private readonly leadLink: HTMLAnchorElement | undefined;
  /** The id, if the page shows another name: from /rename for a worker, or the display name of the domain. Commands need it. */
  private readonly idText = h("code", { class: "id", hidden: true });
  private readonly status = h("div", { class: "session-status" });
  private readonly context = new ContextMeter();
  private readonly control = h("div", { class: "control", hidden: true });
  /** Says that a lead has written its handoff. */
  private readonly handoff = h("div", { class: "control", hidden: true });
  /** Absent for a worker. */
  private readonly avatar: Avatar | undefined;
  private replaceLeader: ReplaceLeader | undefined;
  private readonly menu: HTMLElement;
  private readonly mail = h("a");
  /** Hidden without a board. */
  private readonly boardLink: HTMLAnchorElement;
  private readonly remove: HTMLButtonElement;
  private domain: DomainView | undefined;
  private readonly tab: Tab;
  /** Next to the chat. Only the lead that drafts the config has it. */
  private readonly draft: DraftPanel | undefined;
  private readonly columns: Columns | undefined;
  readonly showConfig: View["showConfig"];
  readonly chat: View["chat"];
  readonly showContext: View["showContext"] = (context) => this.context.update(context);

  /** `reconnect` asks the server for the chat again. */
  constructor(id: string, tab: string, reconnect: () => void) {
    this.id = id;
    if (tab === "terminal") {
      this.tab = new TerminalTab(id);
    } else if (tab === "changes") {
      this.tab = new ChangesTab(id);
    } else if (tab === "board") {
      this.tab = new BoardTab();
    } else {
      const loadAll = () => {
        if (this.chat) this.chat.all = true;
        reconnect();
      };
      const draft = id === CONFIG_LEAD ? new DraftPanel(id, (change) => chat.resize(change)) : undefined;
      const chat: ChatTab = new ChatTab(id, loadAll, reconnect, draft?.line);
      this.draft = draft;
      this.columns = draft && new Columns(chat.element, draft.element, (change) => chat.changeWidth(() => draft.changeWidth(change)));
      this.showConfig = draft && ((news) => draft.receive(news));
      this.chat = { session: id, all: false, receive: (update) => chat.receive(update) };
      this.tab = chat;
    }
    const [domain = "", name = ""] = id.split("/");
    const isLead = name === "lead";
    if (isLead) this.avatar = new Avatar(domain);
    // A lead has no worktree.
    const names = TABS.filter(([name]) => name !== "changes" || !isLead);
    const tabs = names.map(([name, label]) => h("a", { href: `#/s/${id}/${name}`, "aria-current": name === tab ? "page" : undefined }, label));
    this.boardLink = tabs[names.findIndex(([name]) => name === "board")]!;
    this.boardLink.hidden = true;
    this.mail.href = `#/mail/${domain}`;
    this.remove = button(isLead ? "Stop leader" : "Remove worker", () => this.confirmRemove());
    const replace = button("Replace leader", () => this.openReplaceLeader());
    this.menu = isLead ? menu(this.mail, replace, this.remove) : menu(this.remove);
    this.name.textContent = isLead ? domain : name;
    this.idText.textContent = isLead ? domain : id;
    if (!isLead) this.leadLink = h("a", { href: `#/s/${domain}/lead` }, domain);
    const heading = h("h1", {}, this.leadLink, this.name);
    const title = h("div", { class: "title" }, h("div", { class: "names" }, heading, this.idText), h("div", { class: "facts" }, this.status, this.context.element));
    this.element.append(
      // The button of the tab comes and goes, and to the left of the tabs it does not move them.
      h("header", { class: "bar" }, backLink(), this.avatar?.element, title, this.tab.control, h("nav", {}, ...tabs), this.menu),
      this.control,
      this.handoff,
      this.columns?.element ?? this.tab.element,
    );
  }

  close(): void {
    this.replaceLeader?.close();
    this.columns?.close();
    this.tab.close?.();
  }

  private openReplaceLeader(): void {
    if (this.domain) this.replaceLeader ??= new ReplaceLeader(this.domain, () => (this.replaceLeader = undefined));
  }

  update(overview: Overview): void {
    const { domains } = overview;
    const domain = domains.find(({ name }) => this.id.startsWith(`${name}/`));
    this.domain = domain;
    this.avatar?.update(domain?.avatar, domain?.avatarColor);
    this.mail.textContent = domain?.mail ? `Mail (${domain.mail})` : "Mail";
    const session = domain && [leadOf(domain), ...domain.workers].find(({ id }) => id === this.id);
    this.draft?.update(domains, session);
    this.menu.hidden = !session;
    // A lead that nobody has started.
    this.remove.hidden = session?.changed === undefined && session?.role === "lead" && session.status === "exited";
    const written = session?.role === "lead" ? domain?.handoff?.written : undefined;
    this.handoff.hidden = written === undefined;
    if (written !== undefined) {
      this.handoff.replaceChildren(h("p", {}, "The handoff is ready. ", age(written)), button("Open", () => this.openReplaceLeader()));
    }
    if (domain) void this.replaceLeader?.update(domain);
    if (domain) this.showLead(domain);
    if (domain && session) this.show(session, domain, overview);
    else {
      this.tab.lost?.();
      this.status.replaceChildren(`There is no session ${this.id}.`);
    }
  }

  /** The name of the lead, also in the page of a worker. */
  private showLead(domain: DomainView): void {
    const { displayName } = domain;
    const element = this.leadLink ?? this.name;
    element.textContent = domainLabel(domain);
    if (!this.leadLink) return;
    // A long one leaves a place for the name of the worker.
    this.leadLink.classList.toggle("display-name", displayName !== undefined);
    this.leadLink.title = displayName ?? "";
  }

  private show(session: SessionView, domain: DomainView, overview: Overview): void {
    this.tab.update?.(session, domain, overview);
    const posts = countPosts(boardsOf(session, domain));
    this.boardLink.hidden = posts === undefined;
    if (posts !== undefined) {
      this.boardLink.replaceChildren("Board", h("small", {}, ` ${posts}`));
      this.boardLink.title = count(posts, "post");
    }
    const { branch, changed, held, title } = session;
    if (session.role === "worker") this.name.textContent = labelOf(session);
    // The bar can cut a long name.
    this.name.title = this.name.textContent;
    this.idText.hidden = title === undefined && domain.displayName === undefined;
    this.status.dataset.status = statusClass(session);
    const [activity, tasks] = [activityText(session), tasksText(session)];
    // A phone has a place only for the tasks.
    const status = tasks ? [h("span", { class: "activity" }, `${activity}, `), tasks] : [activity];
    this.status.replaceChildren(h("span", { class: "status" }, ...status), ...(changed ? [age(changed)] : []), ...(branch ? [h("code", {}, branch)] : []));
    const isHidden = !isTaken(session, domain);
    const change = () => void (this.control.hidden = isHidden);
    // The line comes after a stop, and the end of the chat stays visible.
    if (this.tab.resize) this.tab.resize(change);
    else change();
    this.control.replaceChildren(
      h("p", {}, `You control this worker.${held > 0 ? ` ${count(held, "message")} of the lead ${held === 1 ? "waits" : "wait"}.` : " Its lead waits."}`),
      button("Release", () => act("release", { session: this.id })),
    );
  }

  private async confirmRemove(): Promise<void> {
    const [domain = "", name] = this.id.split("/");
    if (name === "lead") {
      if (confirm(`Stop the leader of ${domainLabelWithId(this.domain ?? { name: domain })}? Its conversation continues at the next start.`)) await act("lead", { action: "stop", domain });
    } else if (confirm(`Remove ${this.id} and its worktree? orc refuses if work would be lost.`)) {
      if (await act("rm", { session: this.id })) location.hash = "#/";
    }
  }
}
