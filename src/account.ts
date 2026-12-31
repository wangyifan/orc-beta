import { createHash } from "node:crypto";
import { findProgram } from "./launch.ts";
import { runProcess } from "./process.ts";

const TIMEOUT_MS = 5_000;

/** The claude.ai account that Claude Code uses now. The email is private: it goes to the page, and into no file or log. */
export interface Account {
  /** Tells accounts apart in a file. One email can have several organizations, each with its own limits. */
  key: string;
  email: string;
  /** Such as "pro" or "max_20x". */
  plan?: string | undefined;
}

/** Asks Claude Code. Returns undefined without a claude.ai login, and also if there is no answer. */
export async function askAccount(env: NodeJS.ProcessEnv, timeoutMs = TIMEOUT_MS): Promise<Account | undefined> {
  try {
    const { code, stdout } = await runProcess(findProgram("claude", env), ["auth", "status"], { env, timeoutMs });
    return code === 0 ? parseAccount(JSON.parse(stdout)) : undefined;
  } catch {
    // No text of the error: it can have a part of the answer.
    return undefined;
  }
}

function parseAccount(answer: unknown): Account | undefined {
  const { loggedIn, authMethod, email, orgId, orgName, planTier, subscriptionType } = (answer ?? {}) as Record<string, unknown>;
  // An API key has no limits of a subscription, and the answer then has no email.
  if (loggedIn !== true || authMethod !== "claude.ai" || !isText(email)) return undefined;
  const organization = [orgId, orgName].find(isText) ?? "";
  const key = createHash("sha256").update(`${email}\n${organization}`).digest("hex").slice(0, 16);
  return { key, email, plan: [planTier, subscriptionType].find(isText) };
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

const ASK_EVERY_MS = 60_000;

/**
 * The account for the page. `get` answers at once, so it can run each second for an open page. Without calls, nobody
 * asks Claude Code.
 */
export class PresentAccount {
  private readonly ask: () => Promise<Account | undefined>;
  private readonly now: () => number;
  private asked = -Infinity;
  private answered = -Infinity;
  private isAsking = false;
  private account: Account | undefined;

  constructor(ask: () => Promise<Account | undefined>, now: () => number = Date.now) {
    this.ask = ask;
    this.now = now;
  }

  /** Returns undefined until the first answer, without a login, and if the last answer is old. */
  get(): Account | undefined {
    if (!this.isAsking && this.now() - this.asked >= ASK_EVERY_MS) void this.update();
    return this.isKnown ? this.account : undefined;
  }

  /** Tells "no account" and "no answer yet" apart. The account can have changed while no page was open. */
  get isKnown(): boolean {
    return this.now() - this.answered < 2 * ASK_EVERY_MS;
  }

  private async update(): Promise<void> {
    this.isAsking = true;
    this.asked = this.now();
    this.account = await this.ask().catch(() => undefined);
    this.answered = this.now();
    this.isAsking = false;
  }
}
