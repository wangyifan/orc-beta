import { Conversation } from "../chat.ts";

/** In characters. Seven times the largest conversation that the user had on 2027-01-01. */
const MAX_IDLE = 32 * 1024 * 1024;

/**
 * The conversations of all pages. One stays here after its last page has left it, so that the next page needs only what is new.
 * Otherwise each change to the chat would read the whole transcript again, which can have 250 MB.
 */
export class Conversations {
  /** By the directory for the files of the session, which has the home of orc in it. */
  private readonly open = new Map<string, { conversation: Conversation; pages: number }>();
  /** Those without a page. The one that a page left last stands at the end. */
  private readonly idle = new Map<string, Conversation>();
  private readonly limit: number;

  constructor(limit = MAX_IDLE) {
    this.limit = limit;
  }

  /** For one page. It must call `leave` at its end. */
  enter(files: string): Conversation {
    const entry = this.open.get(files) ?? { conversation: this.idle.get(files) ?? new Conversation(), pages: 0 };
    entry.pages++;
    this.open.set(files, entry);
    this.idle.delete(files);
    return entry.conversation;
  }

  leave(files: string): void {
    const entry = this.open.get(files);
    if (!entry || --entry.pages > 0) return;
    this.open.delete(files);
    this.idle.set(files, entry.conversation);
    let size = 0;
    for (const [key, conversation] of [...this.idle].reverse()) {
      size += conversation.size;
      // The last one stays in any case: the user is about to come back to it.
      if (size > this.limit && key !== files) this.idle.delete(key);
    }
  }
}
