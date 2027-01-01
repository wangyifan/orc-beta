import { existsSync } from "node:fs";
import { answerDialog } from "../approve.ts";
import { boardFile, readPosts } from "../board.ts";
import { findBoard } from "../board-command.ts";
import type { Context } from "../commands.ts";
import { runConfig } from "../config-command.ts";
import { findDomain, NAME } from "../config.ts";
import { readDiff } from "../diff.ts";
import { OrcError } from "../errors.ts";
import { readHandoff, readRequest } from "../handoff.ts";
import { interruptTurn } from "../interrupt.ts";
import { replaceLead, runLead } from "../lead.ts";
import { sendMail } from "../mail.ts";
import { readMessages } from "../mailbox.ts";
import { readProposals, runProposals } from "../proposals.ts";
import { runRelease } from "../release.ts";
import { runResume } from "../resume.ts";
import { readConfigDraft } from "../review.ts";
import { cleanText, sendPrompt } from "../send.ts";
import { findSession, runRm } from "../sessions.ts";
import { LEAD } from "../state.ts";
import { addFiles } from "../uploads.ts";
import type { BoardView, ChatQuote, ConfigDraftView, DiffView, HandoffView, MailView, ProposalView, RowsView } from "./api.ts";
import { saveOrder } from "./order.ts";
import { addQuotes, isQuote } from "./quotes.ts";
import { readRows } from "./rows.ts";

type Input = Record<string, unknown>;

/** POST /api/<name>. Each action is one orc command, except for the order of the leads. /api/upload also changes something: it saves a file. */
export const ACTIONS: Record<string, (context: Context, input: Input) => Promise<void>> = {
  rm: (context, input) => runRm([required(input, "session")], context),
  send: async (context, input) => {
    const [files, quotes] = [names(input, "files"), quotesOf(input)];
    const text = cleanText(files.length === 0 ? required(input, "text") : (optional(input, "text") ?? ""));
    if (quotes.length > 0 && text.startsWith("/")) throw new OrcError("a command cannot have a quote");
    if (files.length === 0) return sendPrompt(context, required(input, "session"), addQuotes(quotes, text));
    const session = await findSession(context, [required(input, "session")]);
    const prompt = addQuotes(quotes, addFiles(context.config.home, session, text, files));
    return sendPrompt(context, `${session.domain}/${session.name}`, prompt);
  },
  // The page always names the dialog that it showed.
  approve: (context, input) => {
    const text = optional(input, "text");
    const answer = { choice: required(input, "choice"), id: required(input, "dialog"), text: text === undefined ? undefined : cleanText(text) };
    return answerDialog(context, required(input, "session"), answer);
  },
  interrupt: (context, input) => interruptTurn(context, required(input, "session")),
  resume: (context, input) => runResume([required(input, "session")], context),
  release: (context, input) => runRelease([required(input, "session")], context),
  lead: (context, input) => {
    const [action, domain] = [required(input, "action"), required(input, "domain")];
    // The text of the user always comes with the version of the handoff that the page showed.
    if (action === "new" && (optional(input, "text") ?? optional(input, "written")) !== undefined) {
      const { name } = findDomain(context.config, domain);
      return replaceLead(context, name, { text: cleanText(required(input, "text")), written: required(input, "written") });
    }
    return runLead([action, domain, ...(optional(input, "handoff") === "none" ? ["--no-handoff"] : [])], context);
  },
  mail: async (context, input) => {
    const [files, quotes, chat] = [names(input, "files"), quotesOf(input), chatOf(context, input)];
    const { name: to } = findDomain(context.config, required(input, "domain"));
    const text = cleanText(files.length === 0 ? required(input, "text") : (optional(input, "text") ?? ""));
    // As mail, a command would be only a text, and nobody would run it.
    if (chat !== undefined && text.startsWith("/")) throw new OrcError("a command cannot go to another lead");
    if (chat === undefined && quotes.length > 0) throw new OrcError('"chat" is missing, so nobody knows where the quotes come from');
    const body = addQuotes(quotes, addFiles(context.config.home, { domain: to, name: LEAD }, text, files), chat);
    return sendMail(context, { to, subject: optional(input, "subject"), body, chat });
  },
  proposals: (context, input) => runProposals([required(input, "action"), required(input, "id")], context),
  config: (context, input) => {
    const action = required(input, "action");
    // The page always names the version that it showed.
    if (action === "approve") return runConfig([action, required(input, "id")], context);
    if (action === "reject") return runConfig([action], context);
    throw new OrcError("the page can only approve or reject a draft of the config");
  },
  // Only for the page, so it is no command.
  order: async (context, input) => saveOrder(context.config, names(input, "domains")),
};

/** GET /api/<name> */
export const QUERIES: Record<string, (context: Context, input: Input) => Promise<unknown>> = {
  mail: async ({ config }, input): Promise<MailView[]> =>
    readMessages(config.home, findDomain(config, required(input, "domain")).name, LEAD),
  handoff: async ({ config }, input): Promise<HandoffView> => {
    const { name } = findDomain(config, required(input, "domain"));
    return { ...readHandoff(config.home, name), asked: readRequest(config.home, name) };
  },
  diff: async (context, input): Promise<DiffView> => {
    const { domain, name, state } = await findSession(context, [required(input, "session")]);
    if (state?.role !== "worker") throw new OrcError(`${domain}/${name} is not a worker, so it has no changes`);
    const repo = findDomain(context.config, domain).repos[state.repo];
    if (repo === undefined) throw new OrcError(`repo "${state.repo}" of ${domain}/${name} is not in the config`);
    if (!existsSync(state.directory)) throw new OrcError(`${domain}/${name} has no worktree yet`);
    return readDiff(repo, state.directory);
  },
  rows: async (context, input): Promise<RowsView> =>
    readRows(context, required(input, "session"), { size: Number(optional(input, "size")), mark: optional(input, "mark") ?? "" }),
  board: async ({ config }, input): Promise<BoardView> => {
    const { domain, name } = findBoard(config, `${required(input, "domain")}/${required(input, "board")}`);
    return { posts: readPosts(boardFile(config.home, domain, name)).posts.map(({ time, from, text }) => ({ time, from, text })) };
  },
  proposals: async ({ config }): Promise<ProposalView[]> =>
    readProposals(config.home).map(({ id, description, text }) => ({ id, description, text })),
  config: async (context): Promise<ConfigDraftView | null> => (await readConfigDraft(context)) ?? null,
};

function required(input: Input, name: string): string {
  const value = optional(input, name);
  if (value === undefined) throw new OrcError(`"${name}" is missing`);
  return value;
}

function names(input: Input, name: string): string[] {
  const value = input[name] ?? [];
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) return value;
  throw new OrcError(`"${name}" must be a list of names`);
}

function quotesOf({ quotes = [] }: Input): ChatQuote[] {
  if (Array.isArray(quotes) && quotes.every(isQuote)) return quotes;
  throw new OrcError('"quotes" must be a list of quotes');
}

/** The session whose chat has the text field. It can have ended a moment ago. Its name goes into the title of the message. */
function chatOf({ config }: Context, input: Input): string | undefined {
  const chat = optional(input, "chat");
  if (chat === undefined) return undefined;
  const [domain = "", session = "", ...rest] = chat.split("/");
  if (rest.length > 0 || !NAME.test(session)) throw new OrcError('"chat" must be <domain>/<session>');
  return `${findDomain(config, domain).name}/${session}`;
}

/** A form sends an empty field as "". */
function optional(input: Input, name: string): string | undefined {
  const value = input[name];
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") throw new OrcError(`"${name}" must be a text`);
  return value;
}
