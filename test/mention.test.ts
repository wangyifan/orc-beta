import assert from "node:assert/strict";
import { test } from "node:test";
import { bestLead, deliver, findLeads, joinNames, mentionAt, recipientLabel, waitText, withoutMention } from "../src/browser/mention.ts";
import type { DomainView, SessionView } from "../src/web/api.ts";

const lead = (name: string, status: SessionView["status"] = "done"): SessionView => ({ id: `${name}/lead`, name: "lead", role: "lead", status, user: false, held: 0 });
const domain = (name: string, displayName?: string, more: Partial<DomainView> = {}): DomainView => ({ name, displayName, maxWorkers: 1, mail: 0, workers: [], lead: lead(name), ...more });
const DOMAINS = [domain("web"), domain("shop", "My Web Shop"), domain("tmux_orca"), domain("ai", "网站 助手")];

/** The cursor is at the "|". */
const query = (text: string) => mentionAt(text.replace("|", ""), text.indexOf("|"))?.query;
const found = (query: string, session = "none/lead") => findLeads(DOMAINS, query, session).map(({ name }) => name);

test("@ opens the list at the start of the text and after a space, up to the cursor", () => {
  assert.equal(query("@|"), "");
  assert.equal(query("@we|"), "we");
  assert.equal(query("ask @we|b now"), "we");
  assert.equal(query("line\n@web|"), "web");
  assert.equal(query("@web and @sh|"), "sh");
  assert.equal(query("问 @网站|"), "网站");
  assert.equal(query("@my web sh|"), "my web sh");
});

test("another @ is only a text", () => {
  for (const text of ["|", "|@web", "ada@example.com|", "@web ada@ex|", "@ 5|", "@web\n|", "问@web|", "a@|"]) assert.equal(query(text), undefined, text);
});

test("more letters filter by the shown name and by the domain, in the order of the left column", () => {
  assert.deepEqual(found(""), ["web", "shop", "tmux_orca", "ai"]);
  assert.deepEqual(found("WEB"), ["web", "shop"]);
  assert.deepEqual(found("shop"), ["shop"]);
  assert.deepEqual(found("web  sh"), ["shop"]);
  assert.deepEqual(found("网站"), ["ai"]);
  assert.deepEqual(found("网站 助"), ["ai"]);
  assert.deepEqual(found("orca"), ["tmux_orca"]);
});

test("Enter picks the lead with this name, also if another one stands before it", () => {
  const domains = [domain("shop", "My Web Shop"), domain("webapp"), domain("web"), domain("x", "Docs")];
  const best = (query: string) => bestLead(findLeads(domains, query, "none/lead"), query)?.name;
  assert.deepEqual(["", "w", "we", "web", "WEBA", "web s", "do", "nobody"].map(best), ["shop", "webapp", "webapp", "web", "webapp", "shop", "x", undefined]);
});

test("a path, an unknown name and a name with more text behind it find no lead", () => {
  for (const query of ["src/app.ts", "nobody", "web please", "tmux_orca ", "example.com"]) assert.deepEqual(found(query), [], query);
});

test("the list has no lead whose chat is open, but the lead of an open worker", () => {
  assert.deepEqual(found("", "web/lead"), ["shop", "tmux_orca", "ai"]);
  assert.deepEqual(found("", "web/fix"), ["web", "shop", "tmux_orca", "ai"]);
});

test("a pick takes the @ and its letters out of the text, and one space of two", () => {
  const pick = (text: string) => {
    const [cursor, value] = [text.indexOf("|"), text.replace("|", "")];
    const { text: rest, cursor: next } = withoutMention(value, mentionAt(value, cursor)!);
    return `${rest.slice(0, next)}|${rest.slice(next)}`;
  };
  assert.equal(pick("@web|"), "|");
  assert.equal(pick("@web| check it"), "|check it");
  assert.equal(pick("please ask @web| now"), "please ask |now");
  assert.equal(pick("please ask @my web|"), "please ask |");
  assert.equal(pick("a\n@web|\nb"), "a\n|\nb");
});

test("a recipient has its id if another lead has the same name", () => {
  const domains = [domain("a", "Shop"), domain("b", "shop"), domain("c", "Docs")];
  assert.deepEqual(["a", "b", "c", "gone"].map((name) => recipientLabel(name, domains)), ["Shop (a)", "shop (b)", "Docs", "gone"]);
  assert.equal(recipientLabel("shop", [domain("shop"), domain("x", "Shop")]), "shop");
  assert.deepEqual([[], ["a"], ["a", "b"], ["a", "b", "c"]].map(joinNames), ["", "a", "a and b", "a, b and c"]);
});

test("the page says why a message waits", () => {
  const domains = [domain("web"), domain("infra", undefined, { lead: undefined }), domain("shop", "Shop", { lead: undefined }), domain("ai", "AI", { lead: lead("ai", "exited") })];
  assert.equal(waitText(["web"], domains, true), undefined);
  assert.equal(waitText(["web", "shop"], domains, true), "Shop does not run, so the message waits until it starts.");
  assert.equal(waitText(["infra"], domains, true), "infra does not run, so the message waits until it starts.");
  assert.equal(waitText(["shop", "ai"], domains, true), "Shop and AI do not run, so the message waits until they start.");
  assert.equal(waitText(["web"], domains, false), "The daemon does not run, so the message waits.");
  assert.equal(waitText(["shop"], domains, false), "Shop does not run and the daemon does not run, so the message waits.");
});

test("an error for one lead stops no other one, and the page knows who has the message", async () => {
  const calls: string[] = [];
  const send = async (to: string) => {
    calls.push(to);
    if (to === "b") throw new Error("no place");
  };
  assert.deepEqual(await deliver(["a", "b", "c"], send), { sent: ["a", "c"], failed: [{ to: "b", reason: "no place" }] });
  assert.deepEqual(calls, ["a", "b", "c"]);
});
