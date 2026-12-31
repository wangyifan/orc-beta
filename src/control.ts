import { readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { replaceFile } from "./files.ts";
import { hasLead, putMessage } from "./mailbox.ts";
import { sessionFiles } from "./state.ts";

/**
 * The user can take a worker over from its lead. The control file exists during that time.
 * It is not a part of the state file, because hooks write that file all the time.
 */
export interface Control {
  /** Time of the last sign of the user, in milliseconds. This is the time of the file. */
  seen: number;
  /** True if the user gave the worker an instruction. */
  spoke: boolean;
}

/** Each key of the user renews the control. A time that is not older than this stays, so not each key writes the file. */
const RENEW_MS = 1_000;

/** The first characters of each prompt that orc sends to a worker. Other prompts were typed in the session. */
export const TAGS = { orc: "[orc]", lead: "[from: lead]", user: "[from: user]" };

export function readControl(home: string, domain: string, session: string): Control | undefined {
  const { control } = sessionFiles(home, domain, session);
  try {
    return { seen: statSync(control).mtimeMs, spoke: JSON.parse(readFileSync(control, "utf8")).spoke };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Gives the control of a worker to the user, or keeps it there. */
export function takeControl(home: string, domain: string, session: string, spoke = false): void {
  const { control } = sessionFiles(home, domain, session);
  const present = readControl(home, domain, session);
  if (spoke || !present) replaceFile(control, `${JSON.stringify({ spoke })}\n`);
  else if (Date.now() - present.seen >= RENEW_MS) utimesSync(control, new Date(), new Date());
}

/**
 * What xterm.js sends without a key: answers to queries of tmux (CSI c, n, R, t and $y, OSC, DCS), focus events
 * (CSI I and O) and mouse reports (CSI <). An unknown sequence counts as typed, so that the lead waits in case of doubt.
 * Shift+F3 sends the same text as the answer for a cursor in the first row, so it does not count as typed.
 */
const AUTOMATIC = /^(\x1b\[([?>]?[\d;]*([cnRt]|\$y)|[IO]|<[\d;]+[Mm])|\x1b[\]P][^\x07\x1b]*(\x07|\x1b\\))+$/;

/** True if the input of a web terminal is a key or a paste of the user. */
export function isTyped(input: string): boolean {
  return input !== "" && !AUTOMATIC.test(input);
}

const SUMMARY_REQUEST = `The user gave you instructions and has now handed this session back to your lead.
Write the summary block for the lead. Say what the user asked for, what you changed because of it, and what is open.
If a message of the lead conflicts with an instruction of the user, follow the user and say so.`;

/** Gives the control back to the lead. The daemon then delivers the messages that waited. */
export function releaseControl(home: string, domain: string, session: string): void {
  // First the request, so that the daemon sends it together with the messages of the lead.
  if (readControl(home, domain, session)?.spoke && hasLead(home, domain)) {
    putMessage(home, domain, session, { from: "orc", subject: "the user released this session", body: SUMMARY_REQUEST });
  }
  rmSync(sessionFiles(home, domain, session).control, { force: true });
}

/** Returns the instruction of the user in a prompt, or undefined if the prompt has another source. */
export function userInstruction(prompt: string): { text: string; typed: boolean } | undefined {
  // Claude Code puts a long paste between two such lines, also a paste of orc.
  const text = prompt.replace(/<\/?pasted_content[^>]*>\n?/g, "").trim();
  const pasted = /^\s*<pasted_content/.test(prompt);
  if (text.startsWith(TAGS.user)) return { text: text.slice(TAGS.user.length).trim(), typed: false };
  if (text === "" || text.startsWith(TAGS.orc) || text.startsWith(TAGS.lead)) return undefined;
  // Commands start with "/". Messages of Claude Code itself, such as the end of a subagent, start with "<".
  if (!pasted && /^[/<]/.test(text)) return undefined;
  return { text, typed: true };
}
