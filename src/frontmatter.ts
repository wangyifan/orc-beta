import { parseDocument } from "yaml";

/** Splits a Markdown file that starts with YAML between two "---" lines. Returns undefined for other files. */
export function parseFrontMatter(text: string): { data: Record<string, unknown>; body: string } | undefined {
  const [, yaml, body] = /^---\n(.*?)^---\n(.*)$/ms.exec(text.replace(/\r\n/g, "\n")) ?? [];
  if (yaml === undefined || body === undefined) return undefined;
  const document = parseDocument(yaml);
  if (document.errors.length > 0) return undefined;
  const data: unknown = document.toJS() ?? {};
  return typeof data === "object" && !Array.isArray(data) ? { data: data as Record<string, unknown>, body } : undefined;
}
