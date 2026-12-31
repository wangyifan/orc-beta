import { parseArgs } from "node:util";
import type { Context } from "./commands.ts";
import { warnWithoutDaemon } from "./daemon-status.ts";
import { OrcError, UsageError } from "./errors.ts";
import { hasLead, putMessage } from "./mailbox.ts";
import { checkText, readTextArgument } from "./send.ts";
import { LEAD } from "./state.ts";

/** orc mail <domain> <text|@file> [--subject S] [--reply-to ID] */
export async function runMail(args: string[], context: Context): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { subject: { type: "string" }, "reply-to": { type: "string" } },
  });
  const [to, input, ...rest] = positionals;
  if (to === undefined || input === undefined || rest.length > 0) throw new UsageError("expected <domain> and <text|@file>");
  await sendMail(context, { to, body: readTextArgument(input), subject: values.subject, replyTo: values["reply-to"] });
}

export interface Mail {
  to: string;
  body: string;
  subject?: string | undefined;
  replyTo?: string | undefined;
  /** The session in whose chat on the page the user wrote it. */
  chat?: string | undefined;
}

/** Puts mail of the user or of a lead into the inbox of another lead. */
export async function sendMail(context: Context, { to, body, subject, replyTo, chat }: Mail): Promise<void> {
  const { config, env, print } = context;
  // Mail is the only way to reach another domain, so the scope of the session does not apply.
  if (!Object.hasOwn(config.allDomains, to)) {
    throw new OrcError(`unknown domain "${to}" (known domains: ${Object.keys(config.allDomains).join(", ")})`);
  }
  if (config.scope !== undefined && env.ORC_SESSION !== LEAD) throw new OrcError("only a lead can send mail");
  if (config.scope === to) throw new OrcError(`"${to}" is your own domain`);

  checkText(body);
  if (subject !== undefined && !/^[^\x00-\x1f\x7f]+$/.test(subject)) throw new OrcError("the subject must be one line of text");
  if (replyTo !== undefined && !/^[\w-]+$/.test(replyTo)) throw new OrcError("--reply-to needs the id of a message");
  const id = putMessage(config.home, to, LEAD, { from: config.scope ?? "user", subject, chat, body, reply_to: replyTo });
  print(`queued mail ${id} for ${to}/${LEAD}`);
  if (!hasLead(config.home, to)) context.warn(`${to} has no lead now, so the mail waits for "orc lead start ${to}"`);
  await warnWithoutDaemon(context);
}
