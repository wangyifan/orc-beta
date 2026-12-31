import type { ConfigDraftView, ConfigFileView, ConfigNews, DiffHunk, DomainView } from "../web/api.ts";
import { count, isWorking, labelOfName, leadOf, needsUser, tasksText } from "./status.ts";

/** What the page says about a draft of the config. It has no DOM, so that a test can run it. */

/** Something that the user still has to do so that the config works. */
export type Step = { kind: "lead"; domain: string; /** What the page calls the lead. */ label: string; action: "restart" | "start"; text: string; /** Why it is not possible now. */ off?: string | undefined } | { kind: "web"; command: string };

/** First the steps that are possible now. */
export function stepsOf({ restartLeads, startLeads, restartWeb }: ConfigNews, domains: DomainView[]): Step[] {
  const restarts = restartLeads.map((name): Step => {
    const domain = domains.find((domain) => domain.name === name);
    const label = labelOfName(name, domains);
    const lead = domain && leadOf(domain);
    // Nothing is there to stop. After the start, the list shows if it still has the old config.
    if (!lead || lead.status === "exited") return { kind: "lead", domain: name, label, action: "start", text: "does not run" };
    const tasks = tasksText(lead);
    const text = `needs a restart${tasks === undefined ? "" : `, which ends its ${tasks}`}`;
    const off = needsUser(lead) ? "has a question for you" : isWorking(lead) ? "is in a turn" : undefined;
    return { kind: "lead", domain: name, label, action: "restart", text, off };
  });
  const starts = startLeads.map((domain): Step => ({ kind: "lead", domain, label: labelOfName(domain, domains), action: "start", text: "is new" }));
  const isOff = (step: Step) => Number(step.kind === "lead" && step.off !== undefined);
  const steps = [...restarts, ...starts].sort((a, b) => isOff(a) - isOff(b));
  return restartWeb === undefined ? steps : [...steps, { kind: "web", command: restartWeb }];
}

/** Why the user cannot approve the draft. Undefined if nothing stops the approval. */
export function whyNotApprove({ files, problems, conflicts }: ConfigDraftView): string | undefined {
  if (problems.length > 0) return `the draft has ${count(problems.length, "problem")}`;
  if (conflicts.length > 0) return `somebody else has changed ${count(conflicts.length, "live file")}`;
  return files.length === 0 ? "the draft has no change" : undefined;
}

/** The file that was open stays open, also in another version of the draft. */
export function pickFile(files: ConfigFileView[], open: string | undefined): ConfigFileView | undefined {
  return files.find(({ path }) => path === open) ?? files[0];
}

/** The whole new text as lines without a change. A note on one of them is the same as in the diff. */
export function wholeText(text: string): DiffHunk {
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  return { heading: "", lines: lines.map((text, i) => ({ kind: "same", line: i + 1, text })) };
}

/** What the draft needs after the approval, in one sentence. A domain that the draft adds has only its id until then. */
export function afterApproval({ restartLeads, startLeads, restartWeb }: NonNullable<ConfigDraftView["effects"]>, domains: DomainView[]): string {
  const labels = (names: string[]) => names.map((name) => labelOfName(name, domains)).join(", ");
  const steps = [
    ...(startLeads.length > 0 ? [`start ${labels(startLeads)}`] : []),
    ...(restartLeads.length > 0 ? [`restart ${labels(restartLeads)}`] : []),
    ...(restartWeb === undefined ? [] : ["restart orc web"]),
  ];
  return steps.length === 0 ? "The change works at once after the approval." : `After the approval: ${steps.join(", ")}.`;
}

/** The numbers come from orc, and not from the lead. */
export function sizeOf({ status, added, removed }: ConfigFileView): string {
  return `${status === "changed" ? "" : `${status}, `}+${added} −${removed}`;
}
