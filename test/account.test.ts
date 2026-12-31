import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { type Account, askAccount, PresentAccount } from "../src/account.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(() => (f = new Fixture()));
afterEach(() => f.dispose());

const ANSWER = { loggedIn: true, authMethod: "claude.ai", email: "ada@example.com", orgId: "org-1", orgName: "Example", subscriptionType: "max", planTier: "max_20x" };

/** Lets `claude auth status` print a text. */
function answer(text: string, end = "exit 0"): void {
  writeFileSync(f.claude, `#!/bin/sh\n[ "$*" = "auth status" ] || exit 9\necho '${text}'\n${end}\n`, { mode: 0o755 });
}

async function ask(changes: object = {}) {
  answer(JSON.stringify({ ...ANSWER, ...changes }));
  return askAccount(f.env);
}

test("the account has the email, the plan and a key without private data", async () => {
  const account = await ask();
  assert.deepEqual(account, { key: account?.key, email: "ada@example.com", plan: "max_20x" });
  assert.match(account?.key ?? "", /^[0-9a-f]{16}$/);
  assert.equal((await ask({ planTier: undefined }))?.plan, "max");
  assert.equal((await ask({ planTier: null, subscriptionType: 5 }))?.plan, undefined);
});

test("the key changes with the email and with the organization, and not with the plan", async () => {
  const key = (await ask())?.key;
  assert.equal((await ask({ planTier: "pro", orgName: "New name" }))?.key, key);
  const others = [await ask({ email: "bob@example.com" }), await ask({ orgId: "org-2" }), await ask({ orgId: undefined })];
  assert.equal(new Set([key, ...others.map((account) => account?.key)]).size, 4);
});

test("there is no account without a claude.ai login or a clear answer", async () => {
  for (const changes of [{ loggedIn: false }, { authMethod: "api_key" }, { authMethod: "third_party" }, { email: undefined }, { email: "" }, { email: 5 }]) {
    assert.equal(await ask(changes), undefined, JSON.stringify(changes));
  }
  for (const text of ["", "null", "[]", "5", "Logged in as ada@example.com", "{"]) {
    answer(text);
    assert.equal(await askAccount(f.env), undefined, text);
  }
  answer(JSON.stringify(ANSWER), "exit 1");
  assert.equal(await askAccount(f.env), undefined);
  answer(JSON.stringify(ANSWER), "exec /bin/sleep 5");
  assert.equal(await askAccount(f.env, 100), undefined, "too slow");
  rmSync(f.claude);
  assert.equal(await askAccount(f.env), undefined, "claude is missing");
});

test("the page gets the account at once, and Claude Code hears the question at most once a minute", async () => {
  const [ada, bob] = ["ada", "bob"].map((name) => ({ key: name, email: `${name}@example.com` }));
  let time = 1_000_000;
  let questions = 0;
  let settle: (account: Account | undefined, error?: Error) => Promise<void> = async () => {};
  const present = new PresentAccount(
    () => {
      questions++;
      return new Promise((resolve, reject) => {
        settle = async (account, error) => {
          if (error) reject(error);
          else resolve(account);
          await new Promise(setImmediate);
        };
      });
    },
    () => time,
  );
  assert.equal(questions, 0, "no question without a page");
  assert.equal(present.get(), undefined);
  await settle(ada);
  assert.equal(present.get(), ada);
  time += 59_000;
  assert.deepEqual([present.get(), questions], [ada, 1]);
  time += 1_000;
  assert.deepEqual([present.get(), questions], [ada, 2], "the old answer stays until the new one");
  time += 61_000;
  assert.deepEqual([present.get(), questions], [undefined, 2], "a slow question gets no second one, and the old answer ends");
  await settle(bob);
  assert.equal(present.get(), bob);
  // No page was open for an hour.
  time += 3_600_000;
  assert.equal(present.get(), undefined);
  await settle(undefined, new Error("no answer"));
  assert.equal(present.get(), undefined);
  time += 60_000;
  present.get();
  await settle(ada);
  assert.equal(present.get(), ada);
  time += 60_000;
  present.get();
  await settle(undefined);
  assert.equal(present.get(), undefined, "after a logout");
});
