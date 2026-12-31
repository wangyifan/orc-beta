import type { DomainView, SessionView } from "../web/api.ts";

/** Only the user can answer these. A session that is done waits for its lead. */
export function needsUser({ status, reason }: SessionView): boolean {
  return status === "waiting" && (reason === "permission" || reason === "input");
}

/** True if nobody but the user can bring the session on. The lead of a worker hears of its errors, but a lead has only the user. */
export function waitsForUser(session: SessionView): boolean {
  return needsUser(session) || (session.role === "lead" && session.status === "waiting" && session.reason === "error");
}

/** The sessions that wait for the user, first the one that has waited longest. One without a time is last: nobody knows since when it asks. */
export function waitingSessions(domains: DomainView[]): SessionView[] {
  const since = ({ changed }: SessionView) => (changed === undefined ? Infinity : Date.parse(changed));
  // Two times "Infinity" have no difference, but the subtraction gives NaN.
  return sessionsOf(domains).filter(waitsForUser).sort((a, b) => (since(a) === since(b) ? 0 : since(a) - since(b)));
}

/** The session after the first of `places` that waits, or the first one. After the last one comes the first one again. */
export function nextWaiting(waiting: SessionView[], places: (string | undefined)[]): SessionView | undefined {
  const from = places.map((place) => waiting.findIndex(({ id }) => id === place)).find((i) => i >= 0) ?? -1;
  return waiting[(from + 1) % waiting.length];
}

/** True if the last turn is over and nothing is wrong. */
export function isQuiet({ status, reason }: SessionView): boolean {
  return status === "done" || (status === "waiting" && reason === "idle");
}

/** True if a prompt starts a new turn. */
export function isFree(session: SessionView): boolean {
  return session.status === "done" || (session.status === "waiting" && !needsUser(session));
}

/** True while a turn runs. A background task that goes on after the turn does not count. */
export function isWorking({ status }: SessionView): boolean {
  return status === "working" || status === "starting";
}

/** What still runs in the conversation after the end of the turn, for example a shell. Not a session in the background of Claude Code. */
export function tasksText({ backgroundTasks: tasks }: SessionView): string | undefined {
  return tasks ? count(tasks, "background task") : undefined;
}

export function statusText(session: SessionView): string {
  return [activityText(session), tasksText(session)].filter(Boolean).join(", ");
}

/** The status without the background tasks. */
export function activityText({ status, reason, tool }: SessionView): string {
  if (status === "waiting" && reason === "permission") return "needs your approval";
  if (status === "waiting" && reason === "input") return "asks a question";
  if (status === "waiting" && reason === "error") return "stopped by an error";
  if (status === "waiting") return "idle";
  if (status === "exited") return "not running";
  return status === "working" && tool ? `working, ${tool}` : status;
}

/** What the session asks or answered. The status says "done" already, so the text does not repeat it. */
function messageOf(session: SessionView): string | undefined {
  // The start of a lead or a worker that goes on with its conversation has no message.
  const message = session.message ?? (isQuiet(session) ? session.result?.message : undefined);
  return message?.replace(/^\**done[:：]\**\s*/i, "") || undefined;
}

/** The second line of a row. The background tasks stand before it, and they say enough if there is no message. */
export function lineOf(session: SessionView): string {
  return ((needsUser(session) || isQuiet(session)) && messageOf(session)) || (session.backgroundTasks ? "" : statusText(session));
}

/** The full status, for the tooltip. The column can cut the second line. */
export function fullStatus(session: SessionView, isUnread: boolean): string[] {
  const message = messageOf(session);
  return [isUnread ? `${statusText(session)}, not read yet` : statusText(session), ...(message === undefined ? [] : [message])];
}

/** For the color of a status. */
export function statusClass(session: SessionView): string {
  if (needsUser(session)) return "needs-user";
  return session.reason === "error" ? "error" : session.status;
}

/** For the dot and the colors of a row. A background task has its own mark, because the result can be read or not. */
export function dataOf(session: SessionView, isUnread: boolean): { "data-status": string; "data-tasks": number | undefined } {
  return { "data-status": isUnread ? "unread" : statusClass(session), "data-tasks": session.backgroundTasks };
}

/** True if the user has taken the worker from its lead. Without a lead, nobody waits for the release. */
export function isTaken({ user }: SessionView, { lead }: Pick<DomainView, "lead">): boolean {
  return user && lead !== undefined;
}

/** What the capsules in the left column mean, in words. */
export function controlTexts(session: SessionView, domain: Pick<DomainView, "lead">): string[] {
  if (!isTaken(session, domain)) return [];
  const { held } = session;
  return ["you control this worker", ...(held > 0 ? [`${count(held, "message")} of the lead ${held === 1 ? "waits" : "wait"}`] : [])];
}

/** The workers of a domain in the left column. One that the user has to look at shows in each case. Otherwise nobody would find it. */
export function visibleWorkers(domain: Pick<DomainView, "lead" | "workers">, isOpen: boolean, current?: string): SessionView[] {
  return domain.workers.filter((session) => isOpen || session.id === current || needsUser(session) || isTaken(session, domain));
}

/** What the page calls a worker. */
export function labelOf({ title, name }: SessionView): string {
  return title ?? name;
}

/** What the page calls a lead and its domain. */
export function domainLabel({ name, displayName }: Pick<DomainView, "name" | "displayName">): string {
  return displayName ?? name;
}

/** The same for a question before something that the user cannot take back. Two domains can have the same display name. */
export function domainLabelWithId({ name, displayName }: Pick<DomainView, "name" | "displayName">): string {
  return displayName === undefined ? name : `${displayName} (${name})`;
}

/** The label of a domain that can be gone, or not there yet. */
export function labelOfName(name: string, domains: Pick<DomainView, "name" | "displayName">[]): string {
  return domainLabel(domains.find((domain) => domain.name === name) ?? { name });
}

/** True if the label also fits another worker, so that the user needs the id to tell them apart. */
export function isAmbiguous(session: SessionView, workers: SessionView[]): boolean {
  const plain = (text: string) => text.normalize("NFKC").toLowerCase();
  const label = plain(labelOf(session));
  return workers.some((other) => other.id !== session.id && [labelOf(other), other.name, other.id].map(plain).includes(label));
}

/** Each domain has a lead in the page, also if nobody has started it yet. */
export function leadOf({ name, lead }: Pick<DomainView, "name" | "lead">): SessionView {
  return lead ?? { id: `${name}/lead`, name: "lead", role: "lead", status: "exited", user: false, held: 0 };
}

export function sessionsOf(domains: DomainView[]): SessionView[] {
  return domains.flatMap((domain) => [leadOf(domain), ...domain.workers]);
}

export function count(number: number, noun: string): string {
  return `${number} ${noun}${number === 1 ? "" : "s"}`;
}
