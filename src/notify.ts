import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { Context } from "./commands.ts";
import { type Domain, findDomain, type SlackTarget } from "./config.ts";
import { OrcError } from "./errors.ts";
import { type Present, readPresent } from "./present.ts";
import { findSession } from "./sessions.ts";
import { LEAD } from "./state.ts";

const TIMEOUT_MS = 5_000;
const RETRY_DELAY_MS = 1_000;

/**
 * orc notify <session> [--changed TIME]
 * The hook handler passes --changed. The ping is then only for that one state change.
 */
export async function runNotify(args: string[], context: Context): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { changed: { type: "string" } },
  });
  const session = await findSession(context, positionals);
  const { domain, name, state } = session;
  const config = findDomain(context.config, domain);
  const { slack } = config;
  if (values.changed !== undefined) {
    // The session moved on, for example because the user already answered the prompt.
    if (slack === undefined || state?.changed !== values.changed) return;
  }
  if (slack === undefined) throw new OrcError(`domain "${domain}" has no "notify" in its config`);
  if (!state) throw new OrcError(`${domain}/${name} has no state file`);
  await sendPing(context, config, name, slack, values.changed === undefined ? await readPresent(context, session) : state);
  context.print(`sent a ping about ${domain}/${name}`);
}

export function sendPing({ env }: Pick<Context, "env">, domain: Domain, session: string, slack: SlackTarget, present: Present): Promise<void> {
  // The user needs the id of a worker, and the command below has the id of a lead.
  const label = session === LEAD ? domain.displayName : undefined;
  return postToSlack(slack, pingText(`${domain.name}/${session}`, present, label), env);
}

/** `label` is what the first line calls the session. */
export function pingText(session: string, { status, reason, message }: Pick<Present, "status" | "reason" | "message">, label = session): string {
  const headline = {
    permission: "needs permission",
    input: "has a question",
    error: "stopped with an error",
    idle: "waits for a prompt",
  };
  const what = status === "waiting" && reason ? headline[reason] : `is ${status}`;
  const lines = [`*${escapeSlack(label)}* ${what}`, ...(message ? [escapeSlack(message)] : []), `\`orc attach ${session}\``];
  return lines.join("\n");
}

// Slack gives these characters a meaning: "<!channel>" would alert everybody.
function escapeSlack(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

async function postToSlack({ channel, tokenEnv }: SlackTarget, text: string, env: NodeJS.ProcessEnv): Promise<void> {
  const token = env[tokenEnv];
  if (!token) throw new OrcError(`the environment variable ${tokenEnv} is not set, so orc cannot send a Slack message`);
  const url = `${env.SLACK_API_URL ?? "https://slack.com/api"}/chat.postMessage`;
  try {
    await post(url, token, { channel, text });
  } catch {
    // A lost ping can leave an agent waiting for hours, so try once more.
    await sleep(RETRY_DELAY_MS);
    await post(url, token, { channel, text });
  }
}

async function post(url: string, token: string, message: object): Promise<void> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8", authorization: `Bearer ${token}` },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const { message, cause } = error as Error;
    throw new OrcError(`cannot reach Slack: ${cause instanceof Error ? cause.message : message}`);
  }
  if (!response.ok) throw new OrcError(`Slack answered ${response.status}`);
  // Slack reports most errors with status 200.
  const { ok, error } = (await response.json()) as { ok: boolean; error?: string };
  if (!ok) throw new OrcError(`Slack refused the message: ${error}`);
}
