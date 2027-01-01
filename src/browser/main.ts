import type { BuildState, ChatUpdate, ConfigNews, ContextView, Overview, UsageView } from "../web/api.ts";
import { Bell } from "./bell.ts";
import { buildLine } from "./build-line.ts";
import { button, closeMenus, closeMenusWithKey } from "./client.ts";
import { h, updateAges } from "./dom.ts";
import { homePage, mailPage, proposalsPage, type View } from "./pages.ts";
import { noteResults } from "./results.ts";
import { SessionPage } from "./session.ts";
import { Sidebar } from "./sidebar.ts";
import { leadOf } from "./status.ts";
import { chooseTab } from "./tabs.ts";
import { ThemeButton } from "./theme-button.ts";

const AGE_INTERVAL_MS = 15_000;

const bell = new Bell(() => document.hidden && (bell.isOnDuty ? connect() : pause()));
const sidebar = new Sidebar(new ThemeButton().element, bell.element);
const main = h("main");
const problem = h("div", { class: "problem", role: "alert", hidden: true });
/** Says that the page and the server are not from the same build. */
const build = h("div", { class: "build", role: "status", hidden: true });
document.body.prepend(h("div", { class: "lines" }, problem, build), sidebar.element, main);
/** The hash of the files of this page, which the server has written into it. */
const ownBuild = document.querySelector<HTMLMetaElement>('meta[name="build"]')?.content ?? "";
/** True if this page has met a server that compares the two. */
let hadAnswer = ownBuild !== "";

let view: View = homePage();
let overview: Overview | undefined;
let events: EventSource | undefined;
/** The address of the view. */
let shown: string | undefined;
/** True while the address waits for the next overview, because the page does not know the worker yet. */
let isWaiting = false;

/** Reads the address: #/s/<domain>/<session>[/<tab>], #/mail/<domain>, #/proposals or nothing. */
function readAddress(): { kind: string; domain: string; session: string; tab: string } {
  const [kind = "", domain = "", session = "", tab = ""] = location.hash.replace(/^#\//, "").split("/");
  return { kind, domain, session, tab };
}

/** Returns <domain>/<session>, or undefined if the page shows no session. */
function openSession(): string | undefined {
  const { kind, domain, session } = readAddress();
  return kind === "s" ? `${domain}/${session}` : undefined;
}

/** Returns undefined if the overview does not have the session. */
function isRunning(domain: string, session: string): boolean | undefined {
  const found = overview?.domains.find(({ name }) => name === domain);
  const status = found && [leadOf(found), ...found.workers].find(({ name }) => name === session)?.status;
  return status && status !== "exited" && status !== "queued";
}

/**
 * The address has the page, so a reload or a shared link shows the same thing.
 * `isFresh` is true if the overview is newer than the address. A worker that it does not have does not exist.
 */
function openView(isFresh = false): void {
  const { kind, domain, session, tab: namedTab } = readAddress();
  const tab = kind === "s" ? chooseTab(domain, session, namedTab, isRunning(domain, session) ?? (isFresh ? false : undefined)) : namedTab;
  isWaiting = tab === undefined;
  // A new connection brings a new overview. The present one can be older than a worker that has just started.
  if (tab === undefined) return connect();
  // The address gets the name of the tab, so a reload and "back" show the same tab.
  if (tab !== namedTab) history.replaceState(null, "", `#/s/${domain}/${session}/${tab}`);
  // A click on the session that is already open must not connect its terminal again.
  if (shown === location.hash) return;
  shown = location.hash;
  view.close?.();
  if (kind === "s") view = new SessionPage(`${domain}/${session}`, tab, connect);
  else if (kind === "mail") view = mailPage(domain);
  else if (kind === "proposals") view = proposalsPage();
  else view = homePage();
  document.body.dataset.page = kind || "home";
  main.replaceChildren(view.element);
  show();
  connect();
}

function show(): void {
  if (!overview) return;
  const session = openSession();
  // First, so that a turn that ends in front of the user never shows as new.
  noteResults(overview, document.hidden ? undefined : session);
  sidebar.update(overview, { domain: readAddress().domain, session });
  view.update?.(overview);
}

function showProblem(text: string): void {
  problem.textContent = text;
  problem.hidden = text === "";
}

function showBuild(state: BuildState | undefined): void {
  const line = buildLine(hadAnswer, state);
  const text = h("p", {}, line?.text, ...(line?.command === undefined ? [] : [h("code", {}, line.command), "."]));
  // The page never does this by itself: a text that is not sent is only in the memory of the page.
  build.replaceChildren(text, ...(line?.canReload ? [button("Reload", () => location.reload(), { class: "primary" })] : []));
  build.hidden = line === undefined;
}

/** One connection brings everything. The browser connects again by itself, for example after a restart of `orc web`. */
function connect(): void {
  events?.close();
  const { chat } = view;
  const open = openSession();
  const query = new URLSearchParams({ build: ownBuild, ...(open !== undefined && { open }), ...(chat && { session: chat.session, ...(chat.all && { all: "" }) }) });
  events = new EventSource(`/api/events?${query}`);
  let isCompared = false;
  // Also after a restart of the server, when the browser connects again by itself.
  events.onopen = () => (isCompared = false);
  events.addEventListener("build", ({ data }) => {
    isCompared = hadAnswer = true;
    showBuild(JSON.parse(data) as BuildState);
  });
  events.addEventListener("chat", ({ data }) => chat?.receive(JSON.parse(data) as ChatUpdate));
  events.addEventListener("overview", ({ data }) => {
    if (!isCompared) showBuild(undefined);
    overview = JSON.parse(data) as Overview;
    bell.update(overview);
    if (isWaiting) openView(true);
    else show();
  });
  events.addEventListener("usage", ({ data }) => sidebar.usage.update(JSON.parse(data) as UsageView | null));
  const { showContext, showConfig } = view;
  events.addEventListener("context", ({ data }) => showContext?.(JSON.parse(data) as ContextView | null));
  events.addEventListener("config", ({ data }) => showConfig?.(JSON.parse(data) as ConfigNews));
  events.addEventListener("problem", ({ data }) => showProblem(JSON.parse(data)));
  events.onerror = () => {
    showProblem("No connection to orc web. The agents still run.");
    // The browser gives up if the server refuses, for example because the login has expired.
    if (events?.readyState === EventSource.CLOSED) void fetch("/api/proposals").then(({ status }) => status === 401 && location.reload());
  };
}

function pause(): void {
  events?.close();
  bell.pause();
}

// A browser opens only six connections to one server. So of all hidden pages, only the one that rings gets updates.
document.addEventListener("visibilitychange", () => (!document.hidden ? connect() : bell.isOnDuty || pause()));
addEventListener("hashchange", () => openView());
addEventListener("click", closeMenus);
// Before the first view, so that the chat sees what this has done with the key.
addEventListener("keydown", closeMenusWithKey);
setInterval(() => {
  updateAges();
  sidebar.usage.refresh();
}, AGE_INTERVAL_MS);
openView();
