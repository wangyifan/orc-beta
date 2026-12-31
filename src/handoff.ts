import { existsSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { TAGS } from "./control.ts";
import { OrcError } from "./errors.ts";
import { replaceFile } from "./files.ts";
import { putMessage, quote, readMessages, removeMessage } from "./mailbox.ts";
import { LEAD } from "./state.ts";

/** What a lead leaves for the next lead of its domain. The user can edit it before the change. */
export interface Handoff {
  text: string;
  /** ISO 8601 time of the last change of the file. It names the version that somebody has read. */
  written: string;
}

export function handoffFiles(home: string, domain: string) {
  const directory = join(home, domain);
  return {
    present: join(directory, "handoff.md"),
    /** The last handoff that is used or out of date. The user could have written a part of it, so orc does not delete it. */
    old: join(directory, "state", "handoff.old.md"),
    /** Has the time of the request, because the message is gone from the inbox when the lead begins to write. */
    asked: join(directory, "state", "handoff.asked"),
  };
}

/** Returns undefined if there is no handoff, or an empty one. */
export function readHandoff(home: string, domain: string): Handoff | undefined {
  const { present } = handoffFiles(home, domain);
  // First the time. In the other order, a change between the two could give an old text the new time.
  const written = statSync(present, { throwIfNoEntry: false })?.mtime.toISOString();
  const text = written === undefined ? undefined : readText(present);
  return written === undefined || !text?.trim() ? undefined : { text, written };
}

/** Returns the time of a request that the lead has not answered with a file yet. */
export function readRequest(home: string, domain: string): string | undefined {
  return readHandoff(home, domain) ? undefined : readText(handoffFiles(home, domain).asked)?.trim();
}

/** Returns the handoff with the text of the user. Refuses if the file changed after the user read it. */
export function editHandoff(present: Handoff, { text, written }: Handoff): Handoff {
  if (written !== present.written) {
    throw new OrcError(`the handoff has changed since you opened it, so orc did not overwrite it (read the new version of ${present.written} first)`);
  }
  if (text.trim() === "") throw new OrcError("the handoff is empty");
  return text.trimEnd() === present.text.trimEnd() ? present : { text, written: new Date().toISOString() };
}

export function writeHandoff(home: string, domain: string, text: string): void {
  replaceFile(handoffFiles(home, domain).present, `${text.trimEnd()}\n`);
}

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Moves the handoff away, so that no other lead gets it. Returns false if there is none. */
export function retireHandoff(home: string, domain: string): boolean {
  const { present, old } = handoffFiles(home, domain);
  if (!existsSync(present)) return false;
  renameSync(present, old);
  return true;
}

const SUBJECT = "prepare the handoff to a new lead";

const request = (file: string) => `The user wants to replace you with a new lead. It starts with an empty conversation, your persona and the memory index.
1. Save the lasting facts that are not in the memory of your domain yet.
2. Write the work in progress to ${file}:
   - each worker, its branch, and what you expect from it
   - open questions to the user
   - decisions of the user that are not in the repo or the memory yet
   - the next steps
Keep the file short. Do not repeat what git, \`orc ls\`, the memory or the docs of the repo have already. Leave out a part that has no content. If nothing is in progress, write that in one line.
Do not start new work. The user reads the file and can edit it before the new lead gets it.
Then report one line: the handoff is ready, or what stopped you.`;

/** Puts the request into the inbox of the lead. An older request and an older file are out of date then. */
export function askForHandoff(home: string, domain: string): void {
  retireHandoff(home, domain);
  dropRequests(home, domain);
  const { present, asked } = handoffFiles(home, domain);
  putMessage(home, domain, LEAD, { from: "orc", subject: SUBJECT, body: request(present) });
  replaceFile(asked, `${new Date().toISOString()}\n`);
}

/** The inbox stays for the next lead, but a new lead has nothing to hand over. */
export function dropRequests(home: string, domain: string): void {
  for (const message of readMessages(home, domain, LEAD)) {
    if (message.from === "orc" && message.subject === SUBJECT) removeMessage(home, domain, LEAD, message);
  }
  rmSync(handoffFiles(home, domain).asked, { force: true });
}

/** Builds the first prompt of a new lead. Returns undefined if the domain had no lead before. */
export function firstPrompt(domain: string, handoff: Handoff | undefined, transcript: string | undefined): string | undefined {
  if (!handoff && transcript === undefined) return undefined;
  const parts = [`${TAGS.orc} You are the new lead of ${domain}. You replace an older lead, and you do not have its conversation.`];
  if (handoff) {
    parts.push(
      `The old lead wrote this handoff, and the user could edit it. The last change was at ${handoff.written}. Each line of the handoff starts with ">".`,
      quote(handoff.text),
      "The state can be different now. Check it with `orc ls` and git before you rely on it.",
    );
  } else {
    // A new lead looks at the files of its directory, so it finds the old handoff.
    parts.push(
      "The user started you without a handoff. Look at `orc ls` and git for the work in progress. If there is a `state/handoff.old.md`, do not use it: it is out of date.",
    );
  }
  if (transcript !== undefined) {
    parts.push(`The conversation of the old lead is in ${transcript}. This file is large: search it only for a specific detail, and do not read all of it.`);
  }
  parts.push("Answer now with a short status: what runs, what is open and what comes next. Then wait for the user.");
  return parts.join("\n\n");
}
