import type { ServerResponse } from "node:http";
import type { PresentAccount } from "../account.ts";
import { ChatReader } from "../chat.ts";
import type { Context } from "../commands.ts";
import type { WebConfig } from "../config.ts";
import { readContext } from "../context.ts";
import { filesDirectory, readStates, type SessionState } from "../state.ts";
import { readUsage } from "../usage.ts";
import type { Avatars } from "./avatar.ts";
import type { ContextView, Overview, UsageView } from "./api.ts";
import { readConfigNews } from "./confignews.ts";
import { readOverview } from "./overview.ts";
import { CONFIG_LEAD } from "./shared.ts";

const TICK_MS = 1_000;
/** A comment line shows a broken connection, for example of a phone that sleeps. */
const PING_TICKS = 15;
const CHAT_ROWS = 300;

interface Client {
  response: ServerResponse;
  /** The last data of each event, so that the server sends only changes. */
  sent: Map<string, string>;
  /** Absent if the page shows no chat. */
  chat?: { session: string; reader: ChatReader } | undefined;
  /** The session that the page shows, with each of its tabs. */
  open?: string | undefined;
}

export interface PageOptions {
  /** The page also gets the conversation of this session, but at first only the last rows. */
  chat?: string | undefined;
  limit?: number | undefined;
  /** The page also gets the use of the context window of this session. */
  open?: string | undefined;
}

/** The loops that run. Each address of the server has its own one. */
const loops = new Set<Live>();

/** Updates all pages now, for example after a prompt, so that they do not wait for the next tick. */
export function updatePages(): void {
  for (const live of loops) live.updateSoon();
}

/** Sends the state to every open page with server-sent events. It reads the files only while a page is open. */
export class Live {
  private readonly clients = new Set<Client>();
  private readonly open: () => Pick<Context, "config" | "tmux" | "env">;
  private readonly avatars: Avatars;
  private readonly started: WebConfig;
  private readonly account: PresentAccount;
  /** True if something changed since the start of the last update. */
  private isStale = false;
  /** Ends the pause between two updates. */
  private wake = () => {};

  /** `started` is the config from the start of `orc web`. */
  constructor(open: () => Pick<Context, "config" | "tmux" | "env">, avatars: Avatars, started: WebConfig, account: PresentAccount) {
    this.open = open;
    this.avatars = avatars;
    this.started = started;
    this.account = account;
  }

  add(response: ServerResponse, { chat: session, limit = CHAT_ROWS, open }: PageOptions = {}): void {
    response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
    const chat = session === undefined ? undefined : { session, reader: new ChatReader(limit) };
    const client: Client = { response, sent: new Map(), chat, open };
    this.clients.add(client);
    response.on("close", () => this.clients.delete(client));
    // The loop can be in its pause, and a new page must not wait for it.
    void this.update([client]);
    if (!loops.has(this)) void this.run();
  }

  /** Several calls during one update lead to only one more. */
  updateSoon(): void {
    this.isStale = true;
    this.wake();
  }

  private async run(): Promise<void> {
    loops.add(this);
    for (let tick = 1; this.clients.size > 0; tick++) {
      if (!this.isStale) await this.pause();
      // The last page can have closed during the pause.
      if (this.clients.size === 0) break;
      this.isStale = false;
      await this.update(this.clients);
      if (tick % PING_TICKS === 0) for (const { response } of this.clients) response.write(": ping\n\n");
    }
    loops.delete(this);
  }

  private async pause(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((resolve) => {
      this.wake = resolve;
      timer = setTimeout(resolve, TICK_MS);
    });
    clearTimeout(timer);
  }

  private async update(clients: Iterable<Client>): Promise<void> {
    let problem = "";
    try {
      const context = this.open();
      const overview = await readOverview(context, this.avatars);
      const usage = viewUsage(this.account, context.config.home);
      for (const client of clients) {
        const { session = "", reader } = client.chat ?? {};
        const state = findState(context.config, session);
        const update = state && reader?.read(context.env, state, filesDirectory(context.config.home, state.domain, session.split("/")[1] ?? ""));
        // Before the status: a turn that is over must not come before its rows. The page would take a prompt for lost.
        if (update) send(client, "chat", JSON.stringify(update));
        sendChanged(client, "overview", overview);
        if (usage !== undefined) sendChanged(client, "usage", usage);
        if (client.open !== undefined) sendChanged(client, "context", viewContext(context, overview, client.open));
      }
      const drafting = [...clients].filter(({ open }) => open === CONFIG_LEAD);
      if (drafting.length > 0) {
        const news = readConfigNews(context, this.started, overview);
        for (const client of drafting) sendChanged(client, "config", news);
      }
    } catch (error) {
      // For example a typing error in a domain file. The page shows it until it is gone.
      problem = (error as Error).message;
    }
    for (const client of clients) sendChanged(client, "problem", problem);
  }
}

/** Only for a lead that runs. A worker has the same data, and needs only another condition here. */
function viewContext({ config, env }: Pick<Context, "config" | "env">, { domains }: Overview, id: string): ContextView | null {
  const lead = domains.map(({ lead }) => lead).find((lead) => lead?.id === id);
  const state = lead && lead.status !== "exited" ? findState(config, id) : undefined;
  return (state && readContext(env, state)) ?? null;
}

/**
 * Null without a claude.ai account. Undefined if nobody knows the account yet: the page then keeps what it shows. The key
 * of the account stays here.
 */
function viewUsage(present: PresentAccount, home: string): UsageView | null | undefined {
  const account = present.get();
  if (!account) return present.isKnown ? null : undefined;
  const { key, email, plan } = account;
  return { email, plan, windows: readUsage(home, key) };
}

function findState({ home, domains }: Context["config"], id: string): SessionState | undefined {
  const [domain = "", session = ""] = id.split("/");
  return Object.hasOwn(domains, domain) ? readStates(home, domain).get(session) : undefined;
}

function sendChanged(client: Client, event: string, value: unknown): void {
  const data = JSON.stringify(value);
  if (client.sent.get(event) === data) return;
  client.sent.set(event, data);
  send(client, event, data);
}

function send({ response }: Client, event: string, data: string): void {
  response.write(`event: ${event}\ndata: ${data}\n\n`);
}
