import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const PROJECT = join(import.meta.dirname, "..");

/** The lines of all shell blocks with a "#" that a shell script takes for a comment. */
function comments(text: string): string[] {
  const blocks = [...text.matchAll(/^ *```(?:bash|sh|zsh)\n(.*?)^ *```$/gms)].map(([, block = ""]) => block);
  return blocks.flatMap((block) => block.split("\n")).filter((line) => /(^|\s)#/.test(line));
}

// Readers paste whole blocks. An interactive zsh gives "#" and the words behind it to the command.
test("no command in the docs has a comment", () => {
  const files = ["README.md", "CONTRIBUTING.md", ...readdirSync(join(PROJECT, "docs")).filter((name) => name.endsWith(".md")).map((name) => `docs/${name}`)];
  assert.ok(files.length > 5);
  for (const file of files) assert.deepEqual(comments(readFileSync(join(PROJECT, file), "utf8")), [], file);
  assert.deepEqual(comments("```bash\ncd orc  # a\nsed '/^# x/p'\n```\n\n   ```bash\n   # b\n   ```\n```yaml\nx: 1 # c\n```\n"), ["cd orc  # a", "   # b"]);
});
