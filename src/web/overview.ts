import type { Context } from "../commands.ts";
import type { Domain } from "../config.ts";
import { readControl } from "../control.ts";
import { DAEMON_LOCK } from "../daemon-status.ts";
import type { Dialog } from "../dialog.ts";
import { readHandoff, readRequest } from "../handoff.ts";
import { isLocked } from "../lock.ts";
import { readMessages } from "../mailbox.ts";
import { type Present, readPresents } from "../present.ts";
import { listProposals } from "../proposals.ts";
import { listSessions, type Session } from "../sessions.ts";
import { LEAD, resultOf } from "../state.ts";
import { readTitle } from "../title.ts";
import { toolName } from "../tools.ts";
import type { Avatars, Look } from "./avatar.ts";
import type { DialogView, DomainView, Overview, SessionView } from "./api.ts";
import { listBoards } from "./boards.ts";
import { readOrder } from "./order.ts";
import { arrange } from "./shared.ts";

type Reader = Pick<Context, "config" | "tmux" | "env">;

/** Reads everything that the home page shows from the files of orc and from tmux. */
export async function readOverview(context: Reader, avatars: Avatars): Promise<Overview> {
  const { home, domains } = context.config;
  const looks = await avatars.find(context.config);
  const [daemon, ...views] = await Promise.all([
    isLocked(home, DAEMON_LOCK),
    ...Object.values(domains).map((domain) => readDomain(context, domain, looks.get(domain.name))),
  ]);
  return { daemon, proposals: listProposals(home).length, domains: arrange(views, readOrder(home)) };
}

async function readDomain(context: Reader, { name, displayName, maxWorkers }: Domain, look: Look | undefined): Promise<DomainView> {
  const sessions = await listSessions(context, [name]);
  const presents = await readPresents(context, sessions);
  const views = presents.map((present, i) => viewSession(context, sessions[i]!, present));
  const { home } = context.config;
  const boards = listBoards(home, name, new Map(sessions.flatMap((session) => (session.state ? [[session.name, session.state]] : []))));
  const [written, asked] = [readHandoff(home, name)?.written, readRequest(home, name)];
  return {
    ...{ name, displayName, maxWorkers, avatar: look?.avatar?.version, avatarColor: look?.color },
    mail: readMessages(home, name, LEAD).length,
    handoff: (written ?? asked) === undefined ? undefined : { written, asked },
    lead: views.find((view) => view.name === LEAD),
    workers: views.filter((view) => view.name !== LEAD),
    ...(boards.length > 0 && { boards }),
  };
}

function viewSession({ config: { home }, env }: Reader, { domain, name, state }: Session, { dialog, tool, ...present }: Present): SessionView {
  return {
    ...{ id: `${domain}/${name}`, name, title: state && readTitle(env, state), role: state?.role, ...present },
    tool: tool && toolName(tool),
    result: state && resultOf(state),
    ...(state?.role === "worker" && { repo: state.repo, branch: state.branch, board: state.board }),
    user: readControl(home, domain, name) !== undefined,
    held: name === LEAD ? 0 : readMessages(home, domain, name).length,
    dialog: dialog && viewDialog(dialog),
  };
}

function viewDialog({ id, topic, text, code, isMarkdown, cut, options }: Dialog): DialogView {
  return { id, topic, text, code, isMarkdown, cut, options };
}
