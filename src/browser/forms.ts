import type { DomainView } from "../web/api.ts";
import { run, showOutput } from "./client.ts";
import { h } from "./dom.ts";
import { domainLabel } from "./status.ts";

/** Opens a form in a dialog. It closes when the action succeeds. A refused form keeps its text. */
function openForm(title: string, submit: string, action: string, fixed: Record<string, string>, fields: HTMLElement[]): void {
  const cancel = h("button", { type: "button" }, "Cancel");
  const confirm = h("button", { class: "primary" }, submit);
  // A notice would be behind the dialog.
  const failure = h("p", { class: "failed", role: "alert", hidden: true });
  const form = h("form", {}, h("h2", {}, title), ...fields, failure, h("div", { class: "buttons" }, cancel, confirm));
  const dialog = h("dialog", {}, form);
  dialog.onclose = () => dialog.remove();
  cancel.onclick = () => dialog.close();
  form.onsubmit = async (event) => {
    event.preventDefault();
    confirm.disabled = true;
    failure.hidden = true;
    const input = Object.fromEntries([...new FormData(form)].map(([name, value]) => [name, String(value)]));
    try {
      const output = await run(action, { ...fixed, ...input });
      dialog.close();
      showOutput(output);
    } catch (error) {
      failure.textContent = (error as Error).message;
      failure.hidden = false;
      // In a low window, the dialog scrolls, and Enter in the first field submits too.
      failure.scrollIntoView({ block: "nearest" });
    }
    confirm.disabled = false;
  };
  document.body.append(dialog);
  dialog.showModal();
}

function field(label: string, input: HTMLElement): HTMLElement {
  return h("label", {}, label, input);
}

export function openNewMail(domain: Pick<DomainView, "name" | "displayName">): void {
  openForm(
    `Mail to the lead of ${domainLabel(domain)}`,
    "Send mail",
    "mail",
    { domain: domain.name },
    [
      field("Subject", h("input", { name: "subject", autocomplete: "off" })),
      field("Message", h("textarea", { name: "text", rows: 6, required: true })),
    ],
  );
}
