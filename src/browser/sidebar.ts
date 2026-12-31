import type { DomainView, Overview, SessionView } from "../web/api.ts";
import { arrange } from "../web/shared.ts";
import { Avatar } from "./avatar.ts";
import { run, showNotice } from "./client.ts";
import { age, h, List } from "./dom.ts";
import { moveItem } from "./drag.ts";
import { Folds } from "./folds.ts";
import { icon } from "./icons.ts";
import { LeadDrag } from "./lead-drag.ts";
import { LeadOrder } from "./order.ts";
import { Preview } from "./preview.ts";
import { isUnread } from "./results.ts";
import { controlTexts, count, domainLabel, fullStatus, isAmbiguous, labelOf, labelOfName, leadOf, lineOf, needsUser, nextWaiting, statusClass, statusText, tasksText, visibleWorkers, waitingSessions } from "./status.ts";
import { UsageBar } from "./usage.ts";

/** What the page shows. `domain` is empty on the home page. */
export interface Place {
  domain: string;
  /** <domain>/<session> */
  session?: string | undefined;
}

type Row =
  | { kind: "lead"; domain: string; displayName?: string | undefined; lead: SessionView; avatar?: string | undefined; avatarColor?: string | undefined; workers: number; isOpen: boolean; isUnread: boolean; isCurrent: boolean }
  | { kind: "worker"; session: SessionView; showsId: boolean; control: string[]; isUnread: boolean; isCurrent: boolean };

type LeadRow = Extract<Row, { kind: "lead" }>;

/** The left column: all leads. The workers show for the lead on the page, until the user folds or unfolds a lead. */
export class Sidebar {
  readonly element = h("nav", { class: "sidebar", "aria-label": "Leads" });
  /** Always at the bottom. The list above it scrolls. */
  readonly usage = new UsageBar();
  private readonly waiting = h("button", { type: "button", class: "badge", title: "Open the next session that waits for you", hidden: true, onclick: () => this.openNext() });
  private readonly footer = h("footer");
  private readonly list: List<Row>;
  private readonly folds = new Folds(() => this.redraw());
  private readonly order = new LeadOrder(saveOrder, () => this.redraw());
  private readonly drag: LeadDrag;
  /** For screen readers: the new place of a lead. */
  private readonly place = h("p", { class: "spoken", role: "status" });
  private readonly avatars = new Map<string, Avatar>();
  private readonly rows = h("div", { class: "leads" });
  private shown: [Overview, Place] | undefined;
  /** The domains of the overview, in the order that the user sees. */
  private domains: DomainView[] = [];
  /** The session that the button for the waiting sessions opened last. */
  private visited: string | undefined;
  /** A session that has just opened. Its row has to be in view, unless the user scrolls before that. */
  private revealed: string | undefined;

  /** The tools stand at the top of the column. */
  constructor(...tools: HTMLElement[]) {
    const { rows } = this;
    const brand = h("a", { class: "brand", href: "#/" }, h("img", { src: "/icon.svg", alt: "" }), "orc");
    this.element.append(h("header", {}, brand, this.waiting, ...tools), h("h2", {}, "Leads"), rows, this.footer, this.usage.element, this.place, new Preview(rows).element);
    this.list = new List(rows, keyOf, (row) => (row.kind === "lead" ? leadRow(row, this.avatarOf(row), () => this.folds.toggle(row.domain)) : workerRow(row)));
    this.drag = new LeadDrag(rows, {
      start: () => this.folds.drag(),
      drop: (domain, domains) => this.move(domain, domains),
      // After a tap, the click still has to find its row.
      rest: () => this.folds.press(),
    });
    rows.addEventListener("keydown", (event) => this.key(event));
    // At the list and not at the rows, because a row can draw again between two clicks.
    rows.addEventListener("mousedown", () => this.folds.press());
    rows.addEventListener("click", (event) => this.click(event));
    rows.addEventListener("scroll", () => (this.revealed = undefined));
    // Another tab can read a result.
    addEventListener("storage", () => this.redraw());
  }

  private redraw(): void {
    if (this.shown) this.update(...this.shown);
  }

  /** Alt+Up and Alt+Down move the lead that has the focus. */
  private key(event: KeyboardEvent): void {
    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    const domain = (event.target as Element).closest<HTMLElement>(".lead")?.dataset.domain;
    if (step === undefined || domain === undefined || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const names = this.domains.map(({ name }) => name);
    const from = names.indexOf(domain);
    if (this.drag.isHolding || from + step < 0 || from + step >= names.length) return;
    this.move(domain, moveItem(names, from, from + step));
    document.activeElement?.closest(".lead")?.scrollIntoView({ block: "nearest" });
  }

  /** The names can be older than the last overview: a domain can have come or gone during the drag. */
  private move(domain: string, order: string[]): void {
    const names = arrange(this.shown?.[0].domains ?? [], order).map(({ name }) => name);
    const place = names.indexOf(domain) + 1;
    if (place === 0) return this.redraw();
    this.order.choose(names);
    this.place.textContent = `${labelOfName(domain, this.domains)}, place ${place} of ${names.length}`;
  }

  /** Opens the sessions that wait one after the other. A phone goes back to the list in between, so the page on its own is not enough. */
  private openNext(): void {
    if (!this.shown) return;
    const { session } = this.shown[1];
    const next = nextWaiting(waitingSessions(this.domains), [session, this.visited])?.id;
    this.visited = next;
    if (next === undefined) return;
    if (next !== session) location.hash = `#/s/${next}`;
    else this.reveal(next);
  }

  /** Scrolls only as far as needed. After a click on a row, the list waits for a second click, and only then has its new rows. */
  private reveal(session: string | undefined): void {
    this.revealed = session;
    if (session === undefined || session !== this.folds.session) return;
    const row = this.rows.querySelector("[aria-current]")?.closest(".lead, .worker");
    if (!row) return;
    row.scrollIntoView({ block: "nearest" });
    this.revealed = undefined;
  }

  private click(event: MouseEvent): void {
    const link = (event.target as Element).closest("a");
    // The keyboard has a detail of 0. With a key such as Ctrl, the browser opens the link in another place.
    if (!link || event.detail === 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const lead = this.domains.find((domain) => domain.workers.length > 0 && link.hash === `#/s/${leadOf(domain).id}`);
    const isSecond = this.folds.click(link.hash, lead?.name);
    const isOnPage = link.matches(".lead [aria-current]");
    if (!isSecond && !isOnPage) return;
    // The page is already open. The link would add it to the history once more.
    event.preventDefault();
    if (!isSecond) location.replace(link.href);
  }

  /** A row that draws again gets the same element. */
  private avatarOf({ domain, avatar: version, avatarColor }: LeadRow): HTMLElement {
    let avatar = this.avatars.get(domain);
    if (!avatar) this.avatars.set(domain, (avatar = new Avatar(domain)));
    avatar.update(version, avatarColor);
    return avatar.element;
  }

  update(overview: Overview, place: Place): void {
    if (place.session !== this.shown?.[1].session) this.revealed = place.session;
    this.shown = [overview, place];
    this.folds.open(place);
    const { daemon, proposals } = overview;
    const domains = (this.domains = this.order.apply(overview.domains));
    const waiting = waitingSessions(domains).length;
    document.title = waiting > 0 ? `(${waiting}) orc` : "orc";
    this.waiting.hidden = waiting === 0;
    this.waiting.textContent = `${waiting} ${waiting === 1 ? "waits" : "wait"} for you`;
    this.footer.replaceChildren(
      ...(proposals > 0 ? [h("a", { href: "#/proposals" }, count(proposals, "memory proposal"))] : []),
      ...(daemon ? [] : [h("p", {}, "The daemon does not run, so mail and queued tasks wait. Start it with ", h("code", {}, "orc service install"), ".")]),
    );
    // After the footer, because the footer takes height from the list.
    if (!this.folds.isPressed && !this.drag.isHolding) {
      this.list.update(this.rowsOf(domains, place));
      this.reveal(this.revealed);
    }
  }

  private rowsOf(domains: DomainView[], place: Place): Row[] {
    return domains.flatMap((domain): Row[] => {
      const isOpen = this.folds.isOpen(domain.name);
      const lead = leadOf(domain);
      return [
        {
          ...{ kind: "lead", domain: domain.name, displayName: domain.displayName, lead, avatar: domain.avatar, avatarColor: domain.avatarColor },
          ...{ workers: domain.workers.length, isOpen, isUnread: isUnread(lead), isCurrent: place.session === lead.id },
        },
        ...visibleWorkers(domain, isOpen, this.folds.session).map((session): Row => {
          const isCurrent = place.session === session.id;
          return { kind: "worker", session, showsId: isAmbiguous(session, domain.workers), control: controlTexts(session, domain), isUnread: isUnread(session), isCurrent };
        }),
      ];
    });
  }
}

async function saveOrder(domains: string[]): Promise<boolean> {
  try {
    await run("order", { domains });
    return true;
  } catch (error) {
    showNotice(`The new order of the leads is not saved: ${(error as Error).message}`, true);
    return false;
  }
}

function keyOf(row: Row): string {
  return row.kind === "lead" ? row.lead.id : row.session.id;
}

function spoken(text: string): HTMLElement {
  return h("span", { class: "spoken" }, text);
}

/** For the dot and the colors of a row. A background task has its own mark, because the result can be read or not. */
function dataOf(session: SessionView, isUnread: boolean): Record<string, unknown> {
  return { "data-status": isUnread ? "unread" : statusClass(session), "data-tasks": session.backgroundTasks };
}

/** The second line. Its color says that a session asks, so the words for it are only for screen readers. */
function line(session: SessionView): HTMLElement {
  const [text, status, tasks] = [lineOf(session), statusText(session), tasksText(session)];
  return h(
    "span",
    { class: "message" },
    needsUser(session) && text !== status && spoken(`${status}: `),
    // At the start, because the column can cut the end.
    tasks && h("span", { class: "tasks" }, text ? `${tasks} · ` : tasks),
    text,
  );
}

function workerRow({ session, showsId, control, isUnread, isCurrent }: Extract<Row, { kind: "worker" }>): HTMLElement {
  // The column can cut a long name.
  const names = session.title === undefined ? [session.name] : [session.title, session.id];
  const tooltip = [...names, ...fullStatus(session, isUnread), ...control].join("\n");
  const [taken, waiting] = control;
  return h(
    "a",
    { class: "worker", href: `#/s/${session.id}`, title: tooltip, ...dataOf(session, isUnread), "aria-current": isCurrent && "page" },
    h("i", { class: "dot" }),
    h("span", { class: taken ? "name taken" : "name" }, labelOf(session)),
    waiting && h("span", { class: "held", "aria-hidden": "true" }, String(session.held), icon("message")),
    // Color is not enough, and the number needs its noun.
    taken && spoken(`, ${control.join(", ")}, `),
    isUnread && spoken(", done, not read yet, "),
    session.changed && age(session.changed),
    showsId && h("span", { class: "id" }, session.id),
    // The dot shows the other states. These need words.
    (needsUser(session) || session.reason === "error" || tasksText(session)) && line(session),
  );
}

function leadRow({ domain, displayName, lead, workers, isOpen, isUnread, isCurrent }: LeadRow, avatar: HTMLElement, toggle: () => void): HTMLElement {
  // The column can cut a long name, and commands need the id.
  const names = displayName === undefined ? [] : [displayName, domain];
  const title = [...names, ...fullStatus(lead, isUnread)].join("\n");
  const tasks = tasksText(lead);
  return h(
    "div",
    { class: "lead", "data-domain": domain, ...dataOf(lead, isUnread) },
    avatar,
    h(
      "div",
      { class: "headline" },
      // The link covers the whole row, except for the button.
      h("a", { class: "name", href: `#/s/${lead.id}`, title, "aria-current": isCurrent && "page", "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown" }, domainLabel({ name: domain, displayName }), isUnread && spoken(", done, not read yet"), tasks && spoken(`, ${tasks}`)),
      workers > 0 && moreButton(workers, isOpen, toggle),
    ),
    lead.changed && age(lead.changed),
    line(lead),
  );
}

/** The button is larger than the text, so that it is easy to hit. Only the text shows. */
function moreButton(workers: number, isOpen: boolean, toggle: () => void): HTMLElement {
  const name = count(workers, "worker");
  const title = `${name}: ${isOpen ? "hide" : "show"}`;
  return h(
    "button",
    { type: "button", class: "more", title, "aria-label": name, "aria-expanded": String(isOpen), onclick: toggle },
    h("span", {}, `+${workers}`),
  );
}
